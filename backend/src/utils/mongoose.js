/**
 * Shared `toJSON` options so every model is sent to clients the same way:
 * `id` instead of `_id`, no `__v`, and any listed secret fields removed.
 */
export function toJSONOptions({ hide = [] } = {}) {
  return {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret) {
      delete ret._id;
      for (const field of hide) delete ret[field];
      return ret;
    },
  };
}
