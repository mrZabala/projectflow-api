import { z } from 'zod';

const wikiFields = {
  title: z.string().trim().min(1).max(200),
  parent_id: z.string().uuid().nullable().optional(),
  content_markdown: z.string().max(500000),
};

export const createWikiPageSchema = z.object(wikiFields);
export const updateWikiPageSchema = z.object({
  title: wikiFields.title.optional(),
  parent_id: wikiFields.parent_id,
  content_markdown: wikiFields.content_markdown.optional(),
});
