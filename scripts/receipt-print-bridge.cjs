const { execFile } = require('node:child_process');
const { createServer } = require('node:http');
const { join } = require('node:path');

const host = '127.0.0.1';
const port = 19100;
const maxReceiptBytes = 2 * 1024 * 1024;

function spoolReceipt(printerName, receipt) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', join(__dirname, 'send-raw-receipt.ps1'), '-PrinterName', printerName,
    ], { windowsHide: true, timeout: 15000 }, error => {
      if (error) reject(error);
      else resolve();
    });
    child.stdin.on('error', reject);
    child.stdin.end(receipt);
  });
}

function createPrintBridge(origin, submitReceipt) {
  let printing = false;

  return createServer({ requestTimeout: 15000 }, async (request, response) => {
    const reply = (status, message) => response.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    }).end(message);

    if (request.headers.host !== `${host}:${port}` || request.headers.origin !== origin) {
      return reply(403, 'This site is not authorized to use the receipt printer.');
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    if (request.url !== '/print') return reply(404, 'Unknown print endpoint.');

    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'POST');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
      return reply(204);
    }
    if (request.method !== 'POST') return reply(405, 'Use POST to submit a receipt.');
    if (request.headers['content-type'] !== 'application/octet-stream') {
      return reply(415, 'The print job must contain ESC/POS data.');
    }
    const size = Number(request.headers['content-length']);
    if (!Number.isInteger(size) || size <= 0 || size > maxReceiptBytes) {
      return reply(413, 'The receipt is empty or too large to print.');
    }

    const chunks = [];
    try {
      for await (const chunk of request) chunks.push(chunk);
    } catch {
      return; // The client disconnected before sending the complete receipt.
    }

    if (printing) return reply(409, 'The Epson printer is busy. Try again when the current print job finishes.');
    printing = true;
    try {
      await submitReceipt(Buffer.concat(chunks, size));
      return reply(200, 'OK');
    } catch (error) {
      console.error('Epson spooling failed:', error.message);
      return reply(502, 'The Epson print queue did not confirm the job. Check the printer and the Windows print queue before retrying.');
    } finally {
      printing = false;
    }
  });
}

if (require.main === module) {
  const [posUrl, printerName] = process.argv.slice(2);
  const origin = new URL(posUrl).origin;
  const bridge = createPrintBridge(origin, receipt => spoolReceipt(printerName, receipt));
  bridge.on('error', error => {
    console.error(`Could not start the Epson print bridge on ${host}:${port}: ${error.message}`);
    process.exitCode = 1;
  });
  bridge.listen(port, host, () => {
    console.log(`Receipt printer: ${printerName}`);
    console.log(`POS origin: ${origin}`);
    console.log('Keep this window open while using the register.');
  });
}

module.exports = { createPrintBridge };
