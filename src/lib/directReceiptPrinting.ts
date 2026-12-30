import html2canvas from 'html2canvas';

const printerUrl = 'http://127.0.0.1:9100/print';
const receiptWidthMm = 76;
const printerWidthDots = 576;
// Keep typical receipts in one bitmap so the preview cannot insert gaps through text.
const rasterRowsPerCommand = 2047;
const rasterBreakSearchRows = 32;
const inkThreshold = 200;

export function usesDirectReceiptPrinter() {
  const mode = import.meta.env.VITE_RECEIPT_PRINT_MODE;
  if (mode) return mode === 'escpos';
  return import.meta.env.DEV || ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

function rasterReceipt(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  const width = Math.min(canvas.width, printerWidthDots);
  const height = canvas.height;
  if (!context || !width || !height) throw new Error('Could not render the receipt.');

  const pixels = context.getImageData(0, 0, width, height).data;
  const widthBytes = Math.ceil(width / 8);
  const raster = new Uint8Array(widthBytes * height);
  const inkRows = new Uint8Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      const brightness = (pixels[pixel] + pixels[pixel + 1] + pixels[pixel + 2]) / 3;
      if (brightness >= inkThreshold || pixels[pixel + 3] <= 127) continue;

      raster[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
      inkRows[y] = 1;
    }
  }

  const maxCommands = Math.ceil(height / (rasterRowsPerCommand - rasterBreakSearchRows));
  const job = new Uint8Array(2 + maxCommands * 8 + raster.length + 6);
  job.set([0x1b, 0x40]); // Initialize the printer.
  let offset = 2;

  for (let top = 0; top < height;) {
    let bottom = Math.min(top + rasterRowsPerCommand, height);
    if (bottom < height) {
      // Keep long-receipt seams between lines whenever there is a blank row nearby.
      const blankRow = inkRows.lastIndexOf(0, bottom - 1);
      if (blankRow >= bottom - rasterBreakSearchRows) bottom = blankRow + 1;
    }
    const rows = bottom - top;
    job.set([0x1d, 0x76, 0x30, 0, widthBytes & 0xff, widthBytes >> 8, rows & 0xff, rows >> 8], offset);
    offset += 8;
    job.set(raster.subarray(top * widthBytes, bottom * widthBytes), offset);
    offset += rows * widthBytes;
    top = bottom;
  }
  const cut = [0x1b, 0x64, 2, 0x1d, 0x56, 0];
  job.set(cut, offset);
  return job.subarray(0, offset + cut.length);
}

export async function sendReceiptToDirectPrinter(receipt: HTMLElement) {
  const canvas = await html2canvas(receipt, {
    backgroundColor: '#ffffff',
    foreignObjectRendering: true,
    logging: false,
    scale: printerWidthDots / (receiptWidthMm * 96 / 25.4),
    scrollX: 0,
    scrollY: 0,
    onclone: (_document, clone) => {
      Object.assign(clone.style, {
        display: 'block',
        position: 'fixed',
        left: '0',
        top: '0',
        boxSizing: 'border-box',
        width: `${receiptWidthMm}mm`,
        visibility: 'visible',
        padding: '1mm 1mm 3mm',
      });
    },
  });

  let response: Response;
  const payload = rasterReceipt(canvas);
  try {
    response = await fetch(printerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: payload,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('Could not confirm printing. Check the receipt printer emulator and its receipt list before retrying.');
  }
  if (!response.ok || (await response.text()).trim() !== 'OK') {
    throw new Error('The local receipt printer did not confirm the print job.');
  }
}
