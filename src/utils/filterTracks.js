export function filterTracks(tracks, query) {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return tracks;
  return tracks.filter(
    track =>
      track.name?.toLowerCase().includes(keyword) ||
      track.al?.name?.toLowerCase().includes(keyword) ||
      track.ar?.some(artist => artist.name?.toLowerCase().includes(keyword))
  );
}
