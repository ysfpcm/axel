import OpenAI from 'openai';
import { OpenAIStream, StreamingTextResponse } from 'ai';
import { loadKnowledgeBase } from '@/utils/knowledgeBase';
import { EMBEDDING_DIMENSIONS, getEmbedding } from '@/utils/embedding';
import { cosineSimilarity } from '@/utils/similarity';

interface KnowledgeBaseItem {
  title: string;
  lastUpdated?: string;
  compatibleVersion?: string;
  contentSummary?: string;
  content?: string;
  instructions?: string[];
  examples?: Array<{
    title: string;
    details: string;
  }>;
  promoTypes?: Array<{ type: string; description: string }>;
  features?: Array<{ name: string; description: string }>;
  promoSettings?: Array<{ field: string; description: string }>;
  examplePromos?: Array<{ title: string; details: string }>;
  bulkSetup?: { overview: string; steps: string[] };
  notes?: string[];
  relatedTopics?: Array<{
    title: string;
    lastUpdated: string;
  }>;
  embedding: number[];
}

function isOptionalStringArray(value: unknown): boolean {
  return value == null || (Array.isArray(value) && value.every((entry) => typeof entry === 'string'));
}

function isOptionalRecordArray(value: unknown, fields: string[]): boolean {
  return value == null || (Array.isArray(value) && value.every((entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) &&
    fields.every((field) => typeof entry[field] === 'string')
  ));
}

function hasValidSections(item: KnowledgeBaseItem): boolean {
  return (
    isOptionalStringArray(item.instructions) &&
    isOptionalStringArray(item.notes) &&
    isOptionalRecordArray(item.examples, ['title', 'details']) &&
    isOptionalRecordArray(item.promoTypes, ['type', 'description']) &&
    isOptionalRecordArray(item.features, ['name', 'description']) &&
    isOptionalRecordArray(item.promoSettings, ['field', 'description']) &&
    isOptionalRecordArray(item.examplePromos, ['title', 'details']) &&
    isOptionalRecordArray(item.relatedTopics, ['title', 'lastUpdated']) &&
    (item.bulkSetup == null || (
      typeof item.bulkSetup === 'object' && !Array.isArray(item.bulkSetup) &&
      typeof item.bulkSetup.overview === 'string' &&
      Array.isArray(item.bulkSetup.steps) && isOptionalStringArray(item.bulkSetup.steps)
    ))
  );
}

export async function POST(req: Request): Promise<Response> {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const messages = body && typeof body === 'object' && 'messages' in body ? body.messages : undefined;
    if (
      !Array.isArray(messages) ||
      messages.length === 0 ||
      messages.some((msg) =>
        !msg || typeof msg !== 'object' ||
        (msg.role !== 'user' && msg.role !== 'assistant') ||
        typeof msg.content !== 'string' || !msg.content.trim()
      ) ||
      messages[messages.length - 1].role !== 'user'
    ) {
      return new Response(JSON.stringify({ error: 'Invalid messages format' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Validate OpenAI API key
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'OpenAI API key is not configured.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const openai = new OpenAI({ apiKey });

    // Extract the last user message
    const lastMessage = messages[messages.length - 1];

    // Load and validate the knowledge base
    const knowledgeBase: KnowledgeBaseItem[] = loadKnowledgeBase();
    const validKnowledgeBase = knowledgeBase.filter(
      (item) =>
        item.title &&
        typeof item.title === 'string' &&
        ((typeof item.contentSummary === 'string' && item.contentSummary.trim()) ||
          (typeof item.content === 'string' && item.content.trim())) &&
        hasValidSections(item)
    );

    if (validKnowledgeBase.length === 0) {
      return new Response(JSON.stringify({ error: 'Knowledge base is empty or invalid, or embeddings not computed.' }), { status: 500 });
    }

    if (validKnowledgeBase.some((item) => !Array.isArray(item.embedding) || item.embedding.length === 0)) {
      return new Response(JSON.stringify({
        error: 'Knowledge base embeddings are missing or empty. Regenerate the knowledge base embeddings with the configured model.',
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (validKnowledgeBase.some((item) =>
      !item.embedding.every(Number.isFinite) || !item.embedding.some((value) => value !== 0)
    )) {
      return new Response(JSON.stringify({
        error: 'Knowledge base embeddings contain invalid values or a zero vector. Regenerate the knowledge base embeddings with the configured model.',
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const embeddingMismatchError = 'Knowledge base embeddings do not match the query embedding. Regenerate the knowledge base embeddings with the configured model.';
    if (validKnowledgeBase.some((item) => item.embedding.length !== EMBEDDING_DIMENSIONS)) {
      return new Response(JSON.stringify({ error: embeddingMismatchError }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Generate an embedding for the user's message
    const userEmbedding = await getEmbedding(lastMessage.content);

    if (
      !Array.isArray(userEmbedding) || userEmbedding.length === 0 ||
      !userEmbedding.every(Number.isFinite) || !userEmbedding.some((value) => value !== 0)
    ) {
      return new Response(JSON.stringify({ error: 'Query embedding is empty, contains invalid values, or is a zero vector.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (validKnowledgeBase.some(
      (item) => item.embedding.length !== userEmbedding.length
    )) {
      return new Response(JSON.stringify({
        error: embeddingMismatchError,
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Calculate cosine similarity for each knowledge base item
    const similarities = validKnowledgeBase.map((item) =>
      cosineSimilarity(userEmbedding, item.embedding)
    );

    // Retrieve the top N relevant entries
    const TOP_N = 5;
    const topRelevantInfos = similarities
      .map((score, idx) => ({ score, item: validKnowledgeBase[idx] }))
      .sort((a, b) => b.score - a.score)
      .slice(0, TOP_N)
      .map(({ item }) => item);

    // Construct a context block with relevant knowledge
    const sourcesBlock = topRelevantInfos
      .map((info) => {
        const title = info.title ? `## ${info.title}` : '';
        const contentSummary = info.contentSummary ? `${info.contentSummary}\n` : '';
        const content = info.content || '';
        
        // Format instructions if they exist
        const instructions = info.instructions
          ? `### Instructions:\n${info.instructions.map((step, idx) => `${idx + 1}. ${step}`).join('\n')}`
          : '';

        // Format examples if they exist
        const examples = info.examples
          ? `### Examples:\n${info.examples.map((ex) => `- **${ex.title}:** ${ex.details}`).join('\n')}`
          : '';

        const promoTypes = info.promoTypes
          ? `### Promo Types:\n${info.promoTypes.map((promo) => `- **${promo.type}:** ${promo.description}`).join('\n')}`
          : '';

        const features = info.features
          ? `### Features:\n${info.features.map((feature) => `- **${feature.name}:** ${feature.description}`).join('\n')}`
          : '';

        const promoSettings = info.promoSettings
          ? `### Promo Settings:\n${info.promoSettings.map((setting) => `- **${setting.field}:** ${setting.description}`).join('\n')}`
          : '';

        const examplePromos = info.examplePromos
          ? `### Example Promos:\n${info.examplePromos.map((ex) => `- **${ex.title}:** ${ex.details}`).join('\n')}`
          : '';

        const bulkSetup = info.bulkSetup
          ? `### Bulk Setup:\n${info.bulkSetup.overview}\n${info.bulkSetup.steps.map((step, idx) => `${idx + 1}. ${step}`).join('\n')}`
          : '';

        // Format notes if they exist
        const notes = info.notes
          ? `### Notes:\n${info.notes.map(note => `- ${note}`).join('\n')}`
          : '';

        // Format related topics if they exist
        const relatedTopics = info.relatedTopics
          ? `### Related Topics:\n${info.relatedTopics.map(topic => 
              `- ${topic.title} (Last Updated: ${topic.lastUpdated})`).join('\n')}`
          : '';

        // Combine all sections, filtering out empty ones
        return [
          title,
          contentSummary,
          content,
          instructions,
          examples,
          promoTypes,
          features,
          promoSettings,
          examplePromos,
          bulkSetup,
          notes,
          relatedTopics
        ].filter(Boolean).join('\n\n');
      })
      .join('\n\n---\n\n'); // Add a separator between different knowledge base entries

    // Build a user-specific prompt
    const prompt = `Below is relevant information from our internal knowledge base that may help answer the user's question:

${sourcesBlock}

User's Question: "${lastMessage.content}"

Please provide a concise and helpful response to the user's question. Use the knowledge base information to guide your answer. If your response includes steps, format them as a numbered list using Markdown syntax.`;

    // Call the OpenAI API for a chat completion
    const response = await openai.chat.completions.create({
      model: 'gpt-4o',
      stream: true,
      messages: [
        {
          role: 'system',
          content:
            'You are Axel, a friendly and professional AI assistant for Exatouch. Provide concise, easy-to-understand responses for users with minimal technical knowledge. Always base your answers on the Exatouch knowledge base. Format step-by-step instructions using Markdown numbered lists.'
        },
        // Include prior conversation context if needed
        ...messages.slice(0, -1),
        { role: 'user', content: prompt },
      ],
    });

    // Stream the OpenAI response back to the client
    const stream = OpenAIStream(response);
    return new StreamingTextResponse(stream);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'An unknown error occurred';
    console.error('Error in chat API:', errorMessage);
    return new Response(JSON.stringify({ error: 'An internal server error occurred.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
