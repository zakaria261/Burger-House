export const photoUrl = (id: string) => `/api/photos/${id}`;
const MAX_SIDE = 900;
const MAX_LENGTH = 700_000;

/** Reduces a picture to about 100 KB: fast to send from the kitchen and light to display. */
export async function resizePhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw new Error('Photo illisible. Essayez avec une autre image.');
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d')!;
    // Transparent PNG pictures would otherwise turn black.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.65, 0.5]) {
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.length <= MAX_LENGTH) return data;
    }
    throw new Error('Photo trop lourde. Reprenez-la.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
