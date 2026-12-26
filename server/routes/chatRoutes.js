const express = require('express');
const multer = require('multer');
const {
  sendMessage,
  getMessages,
  getConversations,
} = require('../controllers/chatController');
const {
  askAI,
  askAdminAI,
  uploadRulePdf,
  getRuleDocuments,
  deleteRuleDocument,
} = require('../controllers/ragController');
const { protect, admin } = require('../middleware/authMiddleware');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'), false);
    }
  },
});

const router = express.Router();

router.post('/', protect, sendMessage);
router.post('/ai', protect, askAI);
router.post('/ai-admin', protect, admin, askAdminAI);

router.post('/rules/upload', protect, admin, upload.single('file'), uploadRulePdf);
router.get('/rules', protect, admin, getRuleDocuments);
router.delete('/rules/:id', protect, admin, deleteRuleDocument);

router.get('/conversations', protect, getConversations);
router.get('/:userId', protect, getMessages);

module.exports = router;