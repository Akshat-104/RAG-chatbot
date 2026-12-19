import { GoogleGenAI } from "@google/genai";
import 'dotenv/config';
import logger from '../utils/logger.js';

const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });

/**
 * Sanitize user-controlled input for prompt injection prevention.
 * Strips control characters and limits length.
 */
function sanitizeForPrompt(s, maxLength = 8000) {
    return String(s)
        .replace(/[\x00-\x1F\x7F]/g, '') // Remove control characters
        .slice(0, maxLength);
}

/**
 * Post-generation groundedness check using LLM-as-Judge.
 * Scores how well the answer is supported by the provided context chunks.
 * Returns { score: number, grounded: boolean, explanation: string }
 */
export async function checkGroundedness(answer, contextChunks) {
    const safeAnswer = sanitizeForPrompt(answer);
    const safeContext = contextChunks
        .map((c, i) => `[Chunk ${i + 1}]: ${sanitizeForPrompt(typeof c === 'string' ? c : c.snippet || c.pageContent || '')}`)
        .join('\n\n');

    const prompt = `You are a groundedness evaluator. Your job is to determine whether an AI answer is fully supported by the provided context.

CONTEXT CHUNKS:
${safeContext}

AI ANSWER:
${safeAnswer}

Evaluate the answer on a scale of 0.0 to 1.0:
- 1.0 = Every claim in the answer is directly supported by the context
- 0.5 = Some claims are supported, others are inferred or added
- 0.0 = The answer contains significant information not in the context

Respond in JSON format ONLY:
{"score": <number>, "grounded": <boolean>, "explanation": "<brief reason>"}

Rules:
- "grounded" should be true if score >= 0.7
- Be strict. If the answer adds details not in the context, lower the score.`;

    try {
        const response = await ai.models.generateContent({
            model: "gemini-3.5-flash-lite",
            contents: prompt,
        });

        const text = response.text.replace(/```json\n?|\n?```/g, '').trim();
        return JSON.parse(text);
    } catch (err) {
        logger.error({ err }, 'Groundedness check failed');
        return { score: -1, grounded: false, explanation: "Groundedness check failed" };
    }
}
