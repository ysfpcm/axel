function isOptionalStringArray(value) {
  return value == null || (Array.isArray(value) && value.every((entry) => typeof entry === 'string'));
}

function isOptionalRecordArray(value, fields) {
  return value == null || (Array.isArray(value) && value.every((entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry) &&
    fields.every((field) => typeof entry[field] === 'string')
  ));
}

function isSearchableKnowledgeBaseEntry(item) {
  return (
    item !== null && typeof item === 'object' && !Array.isArray(item) &&
    typeof item.title === 'string' && !!item.title &&
    (item.contentSummary == null || typeof item.contentSummary === 'string') &&
    (item.content == null || typeof item.content === 'string') &&
    ((typeof item.contentSummary === 'string' && !!item.contentSummary.trim()) ||
      (typeof item.content === 'string' && !!item.content.trim())) &&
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

exports.isSearchableKnowledgeBaseEntry = isSearchableKnowledgeBaseEntry;
