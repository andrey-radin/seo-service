/**
 * Реэкспорт чанк-размеров: единственное место, где заданы лимиты вставки unit-джоб.
 * Источник — packages/shared (§6).
 */
export {
  CHUNK_SIZES,
  JOB_INSERT_CHUNK_SIZE,
  chunkArray,
  chunkSizeFor,
  plannedChunkCount,
} from "@seo/shared";
