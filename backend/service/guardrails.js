import { GoogleGenAI } from "@google/genai";
import 'dotenv/config';

const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });

/**
 * Post-generation groundedness check using LLM-as-Judge.
 * Scores how well the answer is supported by the provided context chunks.
 * Returns { score: number, grounded: boolean, explanation: string }
 */
export async function checkGroundedness(answer, contextChunks) {
    const contextText = contextChunks
        .map((c, i) => `[Chunk ${i + 1}]: ${typeof c === 'string' ? c : c.snippet || c.pageContent || ''}`)
        .join('\n\n');

    const prompt = `You are a groundedness evaluator. Your job is to determine whether an AI answer is fully supported by the provided context.

CONTEXT CHUNKS:
${contextText}

AI ANSWER:
${answer}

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
            model: "gemini-2.5-flash",
            contents: prompt,
        });

        const text = response.text.replace(/```json\n?|\n?```/g, '').trim();
        return JSON.parse(text);
    } catch (err) {
        console.error("Groundedness check failed:", err);
        return { score: -1, grounded: false, explanation: "Groundedness check failed" };
    }
}
