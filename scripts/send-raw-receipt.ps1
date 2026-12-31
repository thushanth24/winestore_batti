param (
  [Parameter(Mandatory = $true)]
  [string]$PrinterName
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ReceiptSpooler
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo
    {
        public string DocumentName;
        public string OutputFile;
        public string DataType;
    }

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool OpenPrinter(string printerName, out IntPtr printer, IntPtr defaults);

    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int StartDocPrinter(IntPtr printer, int level, ref DocInfo document);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] data, int size, out int written);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr printer);

    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr printer);

    [DllImport("winspool.drv")]
    private static extern bool AbortPrinter(IntPtr printer);

    [DllImport("winspool.drv")]
    private static extern bool ClosePrinter(IntPtr printer);

    public static void Print(string name, byte[] receipt)
    {
        IntPtr printer;
        if (!OpenPrinter(name, out printer, IntPtr.Zero))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        try
        {
            var document = new DocInfo { DocumentName = "WineStore POS receipt", DataType = "RAW" };
            if (StartDocPrinter(printer, 1, ref document) == 0)
                throw new Win32Exception(Marshal.GetLastWin32Error());

            try
            {
                int written;
                if (!StartPagePrinter(printer) || !WritePrinter(printer, receipt, receipt.Length, out written))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (written != receipt.Length)
                    throw new InvalidOperationException("Windows accepted only part of the receipt.");
                if (!EndPagePrinter(printer) || !EndDocPrinter(printer))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            catch
            {
                AbortPrinter(printer);
                throw;
            }
        }
        finally
        {
            ClosePrinter(printer);
        }
    }
}
'@

$receipt = [System.IO.MemoryStream]::new()
try {
  [Console]::OpenStandardInput().CopyTo($receipt)
  if ($receipt.Length -eq 0) { throw 'The receipt is empty.' }
  [ReceiptSpooler]::Print($PrinterName, $receipt.ToArray())
} finally {
  $receipt.Dispose()
}
