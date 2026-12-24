// api/generate.js
// Server-side proxy to Gemini. The API key stays on the server
// (env GEMINI_API_KEY). Only signed-in users can call it, with rate limits.
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { rateLimit, verifyFirebaseUser, jsonBody } = require('./_lib/security');

const MAX_PROMPT = 4000;

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }
    if (!rateLimit(req, res, 'generate', 15, 60 * 1000)) return;

    let user;
    try {
        user = await verifyFirebaseUser(req);
    } catch (e) {
        console.error('generate: auth check failed:', e && e.message);
        return res.status(500).json({ error: 'AI Engine Error' });
    }
    if (!user) return res.status(401).json({ error: 'Please sign in to use the AI assistant.' });

    const { prompt } = jsonBody(req);
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT) {
        return res.status(400).json({ error: `Prompt must be 1-${MAX_PROMPT} characters.` });
    }
    if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({ error: 'AI Engine Error' });
    }

    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash-lite",
        systemInstruction: "You are the FlowTide Business Architect. Be concise and actionable."
    });

    try {
        const result = await model.generateContent(prompt.trim());
        const response = await result.response;
        res.status(200).json({ text: response.text() });
    } catch (error) {
        res.status(500).json({ error: "AI Engine Error" });
    }
};
