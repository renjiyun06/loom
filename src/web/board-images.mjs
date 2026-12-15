export const boardImageLimit = 16 * 1024 * 1024;
export const boardImageEdge = 4096;

// Clipboard formats vary by app. Rasterize once, retaining transparency and
// discarding metadata. Board documents contain only the resulting asset ID.
async function rasterize(file) {
  if (file.type === 'image/svg+xml' || file.size > 32 * 1024 * 1024)
    throw new Error('请复制 32 MB 以内的位图或截图。');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('无法读取图片，请重新复制图片或截图。');
  const {width, height} = bitmap;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  try {
    for (let scale = Math.min(1, boardImageEdge / Math.max(width, height)); ; scale *= .75) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('图片处理失败，请尝试较小的截图。');
      if (png.size <= boardImageLimit) return {width, height, png};
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

// Resolve images through the same authenticated client as the board, including
// sessions that use a bearer token. Reuse a single blob URL across redraws.
export class BoardImages {
  constructor(api, path) {
    this.api = api;
    this.path = path + '/images';
    this.entries = new Map();
  }

  async upload(file) {
    const {width, height, png} = await rasterize(file);
    const {asset} = await this.api(this.path, {method: 'POST', body: png});
    return {asset, width, height, png};
  }

  remember(asset, png) {
    if (!this.entries.has(asset)) this.entries.set(asset, {url: URL.createObjectURL(png)});
  }

  attach(asset, image) {
    let entry = this.entries.get(asset);
    if (!entry) {
      entry = {};
      this.entries.set(asset, entry);
      entry.loading = this.api(this.path + '/' + asset, {blob: true}).then(blob => {
        if (this.entries.get(asset) === entry) entry.url = URL.createObjectURL(blob);
      }).catch(() => {
        if (this.entries.get(asset) === entry) this.entries.delete(asset);
      });
    }
    if (entry.url) image.setAttribute('href', entry.url);
    else entry.loading.then(() => {
      if (!image.isConnected) return;
      if (entry.url) image.setAttribute('href', entry.url);
      else image.parentElement.classList.add('image-unavailable');
    });
  }

  retain(marks) {
    if (!this.entries.size) return;
    const keep = new Set(marks.filter(mark => mark.type === 'image').map(mark => mark.asset));
    for (const [asset, entry] of this.entries) {
      if (keep.has(asset)) continue;
      if (entry.url) URL.revokeObjectURL(entry.url);
      this.entries.delete(asset);
    }
  }
}
