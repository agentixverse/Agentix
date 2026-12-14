// The zod schema the host reads for a generated type. The schema is the runtime's (load.ts); the type is the one
// generated from the same JSON, so the two agree by construction. The mapping keeps what the host calls on a
// schema typed: an object's `shape` (and `extend`), an array's `element`. It stops at one level, so a recursive
// type (an asset list, a block's group) doesn't unfold forever: the parts below the first level are typed by
// their own generated type.
import type { z } from "zod";

/** One field: an array is a `ZodArray` (its element typed by the generated type), anything else a `ZodType`. */
type Field<V> = V extends readonly unknown[] ? z.ZodArray<z.ZodType<V[number]>> : z.ZodType<V>;

/** A key the type may leave out is optional in the zod shape too, so the parsed type leaves it out as well. */
type Shape<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? z.ZodOptional<Field<Exclude<T[K], undefined>>> : Field<T[K]>;
};

export type ZodOf<T> = T extends readonly unknown[]
  ? z.ZodArray<z.ZodType<T[number]>>
  : T extends object
    ? z.ZodObject<Shape<T>>
    : z.ZodType<T>;

/** A runtime schema, typed as the generated type `T`. */
export const typed = <T>(schema: z.ZodType): ZodOf<T> => schema as unknown as ZodOf<T>;
