# TGG_MIR_US_Form

The Gardener Gin $7 mail-in rebate form (Famille Perrin US). Single-page form hosted on GitHub Pages; submissions go to Formspree.

## Receipt uploads

Receipts are uploaded to the `tgg-mir-receipts` Cloudflare Worker (`cloudflare-worker/tgg-mir-receipts.js`), which saves them in a dedicated Google Drive folder. Formspree receives the Drive link as `receiptUrl`.
