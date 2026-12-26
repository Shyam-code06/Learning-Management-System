const mongoose = require('mongoose');

const ruleDocumentSchema = new mongoose.Schema(
    {
        fileName: { type: String, required: true },
        ruleType: {
            type: String,
            enum: ['payment_rules', 'call_rules'],
            required: true,
        },
        chunkCount: { type: Number, required: true },
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    },
    { timestamps: true }
);

module.exports = mongoose.model('RuleDocument', ruleDocumentSchema);