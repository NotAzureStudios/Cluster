/** The number after the highest one in a series. */
export async function nextEpisode(prisma: any, seriesId: string): Promise<number> {
  const [highest, total] = await Promise.all([prisma.project.aggregate({ where: { seriesId }, _max: { episode: true } }), prisma.project.count({ where: { seriesId } })]);
  return Math.max(highest._max.episode ?? 0, total) + 1;
}
