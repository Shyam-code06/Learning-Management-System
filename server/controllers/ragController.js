const mongoose = require('mongoose');
const pdfParse = require('pdf-parse');
const Enrollment = require('../models/Enrollment');
const RuleDocument = require('../models/RuleDocument');
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const ApiResponse = require('../utils/ApiResponse');

const COLLECTION_NAME = 'lms_rules';
let cachedEmbeddings = null;

async function getLangChainModules() {
  const [
    { ChatGroq },
    { HuggingFaceTransformersEmbeddings },
    { Chroma },
    { RecursiveCharacterTextSplitter },
    { ChatPromptTemplate },
    { StringOutputParser },
    { ChromaClient },
  ] = await Promise.all([
    import('@langchain/groq'),
    import('@langchain/community/embeddings/huggingface_transformers'),
    import('@langchain/community/vectorstores/chroma'),
    import('@langchain/textsplitters'),
    import('@langchain/core/prompts'),
    import('@langchain/core/output_parsers'),
    import('chromadb'),
  ]);

  return {
    ChatGroq,
    HuggingFaceTransformersEmbeddings,
    Chroma,
    RecursiveCharacterTextSplitter,
    ChatPromptTemplate,
    StringOutputParser,
    ChromaClient,
  };
}

function getEmbeddings(HuggingFaceTransformersEmbeddings) {
  if (!cachedEmbeddings) {
    cachedEmbeddings = new HuggingFaceTransformersEmbeddings({
      model: process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2',
    });
  }
  return cachedEmbeddings;
}

async function deleteRuleVectors(whereFilter) {
  const { ChromaClient } = await getLangChainModules();
  const client = new ChromaClient({
    path: process.env.CHROMA_URL || 'http://localhost:8000',
  });

  try {
    const collection = await client.getCollection({ name: COLLECTION_NAME });
    await collection.delete({ where: whereFilter });
  } catch (err) {
    if (!String(err.message || '').toLowerCase().includes('not found')) {
      console.warn('Chroma delete warning:', err.message);
    }
  }
}

async function askWithRag({ question, extraContext = '', persona = 'student' }) {
  const {
    ChatGroq,
    HuggingFaceTransformersEmbeddings,
    Chroma,
    ChatPromptTemplate,
    StringOutputParser,
  } = await getLangChainModules();

  let retrievedDocs = [];
  try {
    const embeddings = getEmbeddings(HuggingFaceTransformersEmbeddings);
    const vectorStore = new Chroma(embeddings, {
      collectionName: COLLECTION_NAME,
      url: process.env.CHROMA_URL || 'http://localhost:8000',
    });
    const retriever = vectorStore.asRetriever({ k: 4 });
    retrievedDocs = await retriever.invoke(question);
  } catch (err) {
    console.warn('Chroma retrieval warning:', err.message);
  }

  const rulesContext = retrievedDocs.length
    ? retrievedDocs
      .map(
        (doc, i) =>
          `[Rule Chunk ${i + 1} | ${doc.metadata?.ruleType || 'rule'} | ${doc.metadata?.fileName || 'unknown'}]\n${doc.pageContent}`
      )
      .join('\n\n')
    : 'No rule PDFs have been uploaded yet.';

  const systemInstruction =
    persona === 'admin'
      ? `You are the "Ecera Platform Intelligence Bot" for the Academy Administrator.
Use the retrieved Official Rules (Payment Rules / Call Rules) and the Platform Statistics below to answer accurately.
If a policy question is not covered in the retrieved rules, state that clearly instead of guessing.`
      : `You are an expert academic and support assistant for "Ecera Learning Management System".
Use the retrieved Official Rules (Payment Rules / Call Rules) and the Student's Enrolled Courses below to answer accurately.
If a policy question is not covered in the retrieved rules, say so clearly and advise contacting support.`;

  const prompt = ChatPromptTemplate.fromMessages([
    ['system', systemInstruction],
    [
      'human',
      `Retrieved Official Rules:
{rulesContext}

Additional Context:
{extraContext}

Question:
{question}`,
    ],
  ]);

  const llm = new ChatGroq({
    apiKey: process.env.GROQ_API_KEY,
    model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    temperature: 0.2,
  });

  const chain = prompt.pipe(llm).pipe(new StringOutputParser());
  const text = await chain.invoke({
    rulesContext,
    extraContext: extraContext || 'None',
    question,
  });

  const sources = [
    ...new Set(retrievedDocs.map((d) => d.metadata?.fileName).filter(Boolean)),
  ];

  return { text, sources };
}

exports.uploadRulePdf = asyncHandler(async (req, res) => {
  const { ruleType } = req.body;

  if (!req.file) {
    throw new ApiError(400, 'PDF file is required');
  }
  if (!['payment_rules', 'call_rules'].includes(ruleType)) {
    throw new ApiError(400, 'ruleType must be payment_rules or call_rules');
  }

  const parsed = await pdfParse(req.file.buffer);
  const rawText = (parsed.text || '').trim();
  if (!rawText) {
    throw new ApiError(400, 'Uploaded PDF contains no extractable text.');
  }

  const {
    HuggingFaceTransformersEmbeddings,
    Chroma,
    RecursiveCharacterTextSplitter,
  } = await getLangChainModules();

  const docId = new mongoose.Types.ObjectId();
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 600,
    chunkOverlap: 100,
  });

  const docs = await splitter.createDocuments(
    [rawText],
    [{ ruleType, fileName: req.file.originalname, docId: String(docId) }]
  );

  // Replace previous vectors for this ruleType
  await deleteRuleVectors({ ruleType });

  const embeddings = getEmbeddings(HuggingFaceTransformersEmbeddings);
  const vectorStore = new Chroma(embeddings, {
    collectionName: COLLECTION_NAME,
    url: process.env.CHROMA_URL || 'http://localhost:8000',
  });

  await vectorStore.addDocuments(docs);

  await RuleDocument.deleteMany({ ruleType });
  const ruleDoc = await RuleDocument.create({
    _id: docId,
    fileName: req.file.originalname,
    ruleType,
    chunkCount: docs.length,
    uploadedBy: req.user._id,
  });

  res
    .status(201)
    .json(new ApiResponse(201, ruleDoc, 'Rule PDF indexed into Chroma successfully'));
});

exports.getRuleDocuments = asyncHandler(async (req, res) => {
  const docs = await RuleDocument.find().sort({ createdAt: -1 });
  res.status(200).json(new ApiResponse(200, docs, 'Rule documents fetched'));
});

exports.deleteRuleDocument = asyncHandler(async (req, res) => {
  const doc = await RuleDocument.findById(req.params.id);
  if (!doc) {
    throw new ApiError(404, 'Rule document not found');
  }

  await deleteRuleVectors({ ruleType: doc.ruleType });
  await doc.deleteOne();

  res.status(200).json(new ApiResponse(200, {}, 'Rule document deleted'));
});

exports.askAI = asyncHandler(async (req, res) => {
  const { message } = req.body;

  if (!message) {
    throw new ApiError(400, 'Message is required');
  }
  if (!process.env.GROQ_API_KEY) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { text: 'GROQ_API_KEY is missing on the server.' },
        'API Key missing'
      )
    );
  }

  const enrollments = await Enrollment.find({ userId: req.user._id }).populate(
    'courseId'
  );

  let courseContext = 'The student is not enrolled in any courses yet.';
  if (enrollments.length > 0) {
    courseContext = 'Enrolled Courses:\n';
    enrollments.forEach((e, index) => {
      if (e.courseId) {
        courseContext += `${index + 1}. ${e.courseId.title}: ${e.courseId.description}\n`;
      }
    });
  }

  try {
    const { text, sources } = await askWithRag({
      question: message,
      extraContext: courseContext,
      persona: 'student',
    });

    res.status(200).json(new ApiResponse(200, { text, sources }, 'AI response generated'));
  } catch (error) {
    console.error('RAG Student AI Error:', error);
    if (error.status === 429) {
      return res.status(200).json(
        new ApiResponse(
          200,
          { text: 'Rate limit reached. Please wait 30-60 seconds and try again.' },
          'Rate limit reached'
        )
      );
    }
    throw new ApiError(500, `AI Error: ${error.message || 'Failed to generate response'}`);
  }
});

exports.askAdminAI = asyncHandler(async (req, res) => {
  const { message, stats } = req.body;

  if (!message) {
    throw new ApiError(400, 'Message is required');
  }
  if (!process.env.GROQ_API_KEY) {
    return res.status(200).json(
      new ApiResponse(
        200,
        { text: 'GROQ_API_KEY is missing on the server.' },
        'API Key missing'
      )
    );
  }

  const platformStats = stats
    ? `Current Platform Statistics:
- Total Revenue: $${stats.totalRevenue || 0}
- Total Students: ${stats.totalStudents || 0}
- Total Courses: ${stats.totalCourses || 0}`
    : 'No platform stats provided.';

  try {
    const { text, sources } = await askWithRag({
      question: message,
      extraContext: platformStats,
      persona: 'admin',
    });

    res
      .status(200)
      .json(new ApiResponse(200, { text, sources }, 'Admin AI response generated'));
  } catch (error) {
    console.error('RAG Admin AI Error:', error);
    if (error.status === 429) {
      return res.status(200).json(
        new ApiResponse(
          200,
          { text: 'Rate limit reached. Please try again in a minute.' },
          'Rate limit reached'
        )
      );
    }
    throw new ApiError(500, `AI Error: ${error.message || 'Failed to generate response'}`);
  }
});