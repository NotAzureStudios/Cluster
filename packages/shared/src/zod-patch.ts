import { z } from "zod";

/**
 * A partial "patch" version of an object schema. Unlike `.partial()`, fields
 * left out stay out: zod 4 would fill them from `.default()` and a PATCH
 * would silently reset them.
 */
export function patchOf<T extends z.ZodObject>(schema: T): ReturnType<T["partial"]> {
  const undefaulted: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape as Record<string, z.ZodType>)) {
    if (field instanceof z.ZodDefault) undefaulted[key] = field.unwrap() as z.ZodType;
  }
  return schema.extend(undefaulted).partial() as ReturnType<T["partial"]>;
}
