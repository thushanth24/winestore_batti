import html2canvas from 'html2canvas';

const useEmulator = import.meta.env.VITE_RECEIPT_PRINT_MODE === 'emulator';
const printerUrl = useEmulator ? 'http://127.0.0.1:9100/print' : 'http://127.0.0.1:19100/print';
const receiptWidthMm = 76;
const printerWidthDots = 576;
// The TM-T82 graphics command has a 16-bit payload length and uses up to 72 bytes per row.
const rasterRowsPerCommand = useEmulator ? 2047 : 900;
const rasterBreakSearchRows = 32;
const inkThreshold = 200;
const printBufferedGraphics = [0x1d, 0x28, 0x4c, 2, 0, 48, 50];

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
  const commandOverhead = useEmulator ? 8 : 15 + printBufferedGraphics.length;
  const cut = useEmulator ? [0x1b, 0x64, 2, 0x1d, 0x56, 0] : [0x1d, 0x56, 66, 0];
  const job = new Uint8Array(2 + maxCommands * commandOverhead + raster.length + cut.length);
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
    const bitmap = raster.subarray(top * widthBytes, bottom * widthBytes);
    const payloadLength = 10 + bitmap.length;
    // The TM-T82 stores a raster strip with GS ( L function 112, then prints it with function 50.
    const header = useEmulator
      ? [0x1d, 0x76, 0x30, 0, widthBytes & 0xff, widthBytes >> 8, rows & 0xff, rows >> 8]
      : [0x1d, 0x28, 0x4c, payloadLength & 0xff, payloadLength >> 8, 48, 112, 48, 1, 1, 49,
        width & 0xff, width >> 8, rows & 0xff, rows >> 8];
    job.set(header, offset);
    offset += header.length;
    job.set(bitmap, offset);
    offset += bitmap.length;
    if (!useEmulator) {
      job.set(printBufferedGraphics, offset);
      offset += printBufferedGraphics.length;
    }
    top = bottom;
  }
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
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error(useEmulator
      ? 'Could not reach the receipt emulator. Check its receipt list before retrying.'
      : 'Could not confirm printing. Check that the Epson print bridge is running, allow access to apps on this device if prompted, and check the Windows print queue before retrying.');
  }
  const result = (await response.text()).trim();
  if (!response.ok || result !== 'OK') {
    throw new Error(response.headers.get('Content-Type') === 'text/plain; charset=utf-8' && result
      ? result
      : 'The local receipt printer did not confirm the print job.');
  }
}
