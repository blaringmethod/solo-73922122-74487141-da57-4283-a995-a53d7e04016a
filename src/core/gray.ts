/**
 * 从 Canvas 解码后的 ImageData 提取 8 位灰度。
 *
 * 目标输入是 8 位灰度 PNG（PNG color type 0, bit depth 8）。浏览器把它
 * 绘制到 canvas 后，R=G=B 即为原始灰度字节；这里取 R 通道并检测三通道
 * 是否一致，若不一致（例如误载入彩色 PNG）则用 Rec.709 亮度兜底并标记。
 */

export interface GrayImage {
  width: number;
  height: number;
  /** 长度 width*height，每个元素为 0..255 原始灰度 */
  gray: Uint8Array;
  /** 三通道是否完全一致（真正的灰度图） */
  neutral: boolean;
}

export function extractGrayImage(imageData: ImageData): GrayImage {
  const { width, height, data } = imageData;
  const gray = new Uint8Array(width * height);
  let neutral = true;
  for (let p = 0, i = 0; i < data.length; i += 4, p += 1) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const isGrayPixel = r === g && g === b;
    if (!isGrayPixel) neutral = false;
    // 灰度 PNG 每个像素 R=G=B，直接取 R；彩色图用 Rec.709 亮度兜底。
    gray[p] = isGrayPixel ? r : Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  return { width, height, gray, neutral };
}

export function grayAt(img: GrayImage, x: number, y: number): number {
  const xi = Math.max(0, Math.min(img.width - 1, Math.round(x)));
  const yi = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  return img.gray[yi * img.width + xi];
}
