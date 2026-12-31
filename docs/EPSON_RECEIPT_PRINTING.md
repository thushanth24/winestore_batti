# Epson TM-T82 receipt printing

The POS sends sale and coinage receipts directly to the shop's Epson TM-T82 (model M325A, variant 302) through a local Windows print bridge. The receipt layout uses the printer's 576-dot print area on an 80 mm roll. [Epson TM-T82 technical reference](https://download4.epson.biz/sec_pubs/bs/pdf/TM-T82_eng_trg_revB_01.pdf#page=28)

1. Confirm that the Epson TM-T82 appears in **Printers & scanners**. If the queue is missing, install the Epson TM-T82 Windows driver. [Epson TM-T82 support](https://www.epson.co.in/Support/Printers/Point-of-Sale/Receipt-Printers/Epson-TM-T82/s/SPT_C31CB10302)
2. On the register PC, have Node.js, Edge or Chrome, and a copy of the repository available. Run the launcher from the repository root, replacing the example address with the shop's POS URL as it appears after any redirects.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\start-receipt-pos.ps1 -PosUrl 'https://your-pos.example/pos'
   ```

   If Windows lists more than one matching Epson queue or the queue has a custom name, append `-PrinterName 'Exact Windows printer name'`.

3. Keep the PowerShell window open during register use. Click **Print** in the POS. If the browser asks for access to apps on this device or the local network, allow it for the POS site. That permission lets the browser reach the local print bridge. [Chrome Local Network Access guide](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

Print a coinage receipt to verify printing and cutting before using the register for sales. If the POS reports an unconfirmed print, check the Windows queue and the printer before retrying to avoid duplicate receipts.
