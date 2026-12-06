import * as dotenv from "dotenv";
import OpenAI from "openai";
import fs from "fs";
import path from "path";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "../utils/embeddingConfig.js";
import { isSearchableKnowledgeBaseEntry } from "../utils/knowledgeBaseValidation.js";

// Load environment variables from .env
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

// Path to the knowledge base JSON file
const knowledgeBasePath = path.join(process.cwd(), "data", "knowledgeBaseWithEmbeddings.json");

export function loadKnowledgeBase() {
  if (!fs.existsSync(knowledgeBasePath)) {
    throw new Error(`Knowledge base file not found at path: ${knowledgeBasePath}`);
  }

  const knowledgeBaseData = fs.readFileSync(knowledgeBasePath, "utf8");
  return JSON.parse(knowledgeBaseData) as KnowledgeItem[];
}

// Interface for a knowledge base item
interface KnowledgeItem {
  title: string;
  lastUpdated?: string;
  compatibleVersion?: string;
  contentSummary?: string;
  content?: string;
  instructions?: string[];
  examples?: { title: string; details: string }[];
  promoTypes?: { type: string; description: string }[];
  features?: { name: string; description: string }[];
  examplePromos?: { title: string; details: string }[];
  bulkSetup?: { overview: string; steps: string[] };
  notes?: string[];
  relatedTopics?: { title: string; lastUpdated: string }[];
  url?: string;
  embedding?: number[];
  promoSettings?: { field: string; description: string }[];
}

/**
 * Constructs a string payload for embedding generation by combining relevant fields of a knowledge base item.
 * @param item The KnowledgeItem to process.
 * @returns A concatenated string of relevant fields.
 */
function buildEmbeddingText(item: KnowledgeItem): string {
  const parts: string[] = [];

  if (item.title) parts.push(`Title: ${item.title}`);
  if (item.contentSummary) parts.push(`Content Summary: ${item.contentSummary}`);
  if (item.content) parts.push(`Content: ${item.content}`);
  if (item.instructions?.length)
    parts.push(
      `Instructions:\n${item.instructions.map((step, idx) => `${idx + 1}. ${step}`).join("\n")}`
    );
  if (item.examples?.length)
    parts.push(
      `Examples:\n${item.examples.map((ex) => `- ${ex.title}: ${ex.details}`).join("\n")}`
    );
  if (item.promoTypes?.length)
    parts.push(
      `Promo Types:\n${item.promoTypes.map((promo) => `- ${promo.type}: ${promo.description}`).join("\n")}`
    );
  if (item.features?.length)
    parts.push(
      `Features:\n${item.features.map((feature) => `- ${feature.name}: ${feature.description}`).join("\n")}`
    );
  if (item.promoSettings?.length)
    parts.push(
      `Promo Settings:\n${item.promoSettings.map((setting) => `- ${setting.field}: ${setting.description}`).join("\n")}`
    );
  if (item.examplePromos?.length)
    parts.push(
      `Example Promos:\n${item.examplePromos.map((example) => `- ${example.title}: ${example.details}`).join("\n")}`
    );
  if (item.bulkSetup)
    parts.push(
      `Bulk Setup:\n${item.bulkSetup.overview}\n${item.bulkSetup.steps.map((step, idx) => `${idx + 1}. ${step}`).join("\n")}`
    );
  if (item.notes?.length)
    parts.push(`Notes:\n${item.notes.map((note) => `- ${note}`).join("\n")}`);
  if (item.relatedTopics?.length)
    parts.push(
      `Related Topics:\n${item.relatedTopics
        .map((topic) => `- ${topic.title} (Last Updated: ${topic.lastUpdated})`)
        .join("\n")}`
    );

  return parts.join("\n\n").trim();
}

/**
 * Generates an embedding for a given text using OpenAI's Embedding API.
 * @param openai An instance of the OpenAI class.
 * @param text The text to generate an embedding for.
 * @returns A promise that resolves to the embedding vector.
 */
async function getEmbedding(openai: OpenAI, text: string): Promise<number[]> {
  try {
    const response = await openai.embeddings.create({
      model: EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIMENSIONS,
      input: text,
    });

    const embedding = response.data?.[0]?.embedding;
    if (
      Array.isArray(embedding) && embedding.length > 0 &&
      embedding.every(Number.isFinite) && embedding.some((value) => value !== 0)
    ) {
      return embedding;
    } else {
      throw new Error("Embedding data is empty, invalid, or a zero vector.");
    }
  } catch (error: any) {
    console.error("Error generating embedding:", error.message || error);
    throw new Error("Failed to generate embedding.");
  }
}

/**
 * Precomputes embeddings for all knowledge base items and saves the updated data back to the JSON file.
 */
async function precomputeEmbeddings() {
  try {
    // Check if API key is set
    if (!process.env.OPENAI_API_KEY) {
      throw new Error("OPENAI_API_KEY is not set in the environment variables.");
    }

    // Ensure the knowledge base file exists
    if (!fs.existsSync(knowledgeBasePath)) {
      throw new Error(`Knowledge base file not found: ${knowledgeBasePath}`);
    }

    // Load and parse the knowledge base
    const knowledgeBaseData = fs.readFileSync(knowledgeBasePath, "utf8");
    const knowledgeBase: KnowledgeItem[] = JSON.parse(knowledgeBaseData);

    if (!Array.isArray(knowledgeBase) || knowledgeBase.length === 0) {
      throw new Error("Knowledge base is empty or invalid.");
    }

    console.log("Loaded Knowledge Base:", knowledgeBase);

    const preparedEntries = knowledgeBase.map((item, index) => {
      try {
        if (!isSearchableKnowledgeBaseEntry(item)) {
          throw new Error(`Knowledge base item at index ${index} is not searchable. Check its title, content, and optional sections.`);
        }
        const textForEmbedding = buildEmbeddingText(item);
        if (!textForEmbedding.trim()) {
          throw new Error(`No meaningful content for item: ${item.title}`);
        }
        return { item, textForEmbedding };
      } catch (error: any) {
        console.error(`Error preparing knowledge base item at index ${index}:`, error.message || error);
        throw error;
      }
    });

    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const updatedKnowledgeBase: KnowledgeItem[] = [];

    for (const { item, textForEmbedding } of preparedEntries) {
      try {
        console.log(`Embedding text for "${item.title}":`, textForEmbedding);

        const embedding = await getEmbedding(openai, textForEmbedding);
        if (embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(`Expected ${EMBEDDING_DIMENSIONS} embedding dimensions, received ${embedding.length}.`);
        }
        updatedKnowledgeBase.push({ ...item, embedding });
        console.log(`Generated embedding for: ${item.title}`);
      } catch (error: any) {
        console.error(`Error generating embedding for "${item.title}":`, error.message || error);
        throw error;
      }
    }

    const tempDir = fs.mkdtempSync(path.join(path.dirname(knowledgeBasePath), ".embeddings-"));
    try {
      const tempPath = path.join(tempDir, path.basename(knowledgeBasePath));
      const mode = fs.statSync(knowledgeBasePath).mode & 0o777;
      fs.writeFileSync(tempPath, JSON.stringify(updatedKnowledgeBase, null, 2), { encoding: "utf8", mode });
      fs.chmodSync(tempPath, mode);
      fs.renameSync(tempPath, knowledgeBasePath);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
    console.log("Precomputed embeddings saved to knowledgeBaseWithEmbeddings.json.");
  } catch (error: any) {
    console.error("Error during embedding precomputation:", error.message || error);
    process.exitCode = 1;
  }
}

// Execute embedding precomputation
precomputeEmbeddings();
