# Epson TM-T82 receipt printing

WineStore prints sale receipts, old invoices, and coinage through the Epson TM-T82 Windows driver. The register launcher opens Edge or Chrome with silent printing enabled. [Chromium print switches](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/common/chrome_switches.h)

1. In **Control Panel → Devices and Printers**, right-click **EPSON TM-T82 Receipt (1)** and choose **Set as default printer**. On newer Windows versions use **Printers & scanners** and turn off **Let Windows manage my default printer**. [Microsoft default-printer setup](https://support.microsoft.com/en-us/windows/hardware/printer/set-a-default-printer-in-windows)
2. Right-click the same Epson queue and open **Printing preferences**. Set **Orientation** to **Portrait** and **Paper size** to **Roll Paper 80 × 297 mm**, or the driver's equivalent 80 mm roll preset. Save the preferences. [Epson Advanced Printer Driver paper settings](https://files.support.epson.com/pdf/pos/bulk/apd6_printer_en_reva.pdf#page=23)
3. Extract the silent-print launcher ZIP on the register. If Windows shows **Unblock** in the ZIP's **Properties**, select it before extracting. Close the existing WineStore window, double-click **Start Epson Printing.cmd**, then paste the shop's POS address. The launcher opens a dedicated register window. Sign in there on first use.
4. Use **Print** from that window. For an old bill, open **OLDINV**, select the invoice, then click **Print invoice**. Print a coinage receipt first to verify the paper size and cut. Opening WineStore from the original browser shortcut uses the original browser print settings.

### Starting from the repository

Run the launcher from the repository root with the shop's POS address.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\start-receipt-pos.ps1 -PosUrl 'https://your-pos.example/pos'
```

If the Epson queue has a custom name, set that queue as the Windows default and append `-PrinterName 'Exact Windows printer name'`.
