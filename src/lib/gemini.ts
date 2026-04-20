import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export async function summarizeDocument(name: string, type: string) {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `You are an EDMS assistant. Briefly summarize what a document named "${name}" with extension "${type}" might contain and why it might be important. Keep it under 3 sentences.`,
    });
    return response.text;
  } catch (error) {
    console.error("Gemini sumary error:", error);
    return "Could not generate summary.";
  }
}
