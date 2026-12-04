export const skipFor = ({ page, limit }) => (page - 1) * limit;

export const paginationMeta = ({ page, limit }, total) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit),
});
