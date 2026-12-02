# Fonts for the PDFs

Invoices, packing slips and shipping labels embed these fonts (only the characters each document
uses), so they can print the rupee sign (₹) and Hindi (Devanagari) names and addresses:

| File | Font | Copyright |
| --- | --- | --- |
| `NotoSans-Regular.ttf`, `NotoSans-Bold.ttf` | Noto Sans | Copyright 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic) |
| `NotoSansDevanagari-Regular.ttf`, `NotoSansDevanagari-Bold.ttf` | Noto Sans Devanagari | Copyright 2022 The Noto Project Authors (https://github.com/notofonts/devanagari) |

Downloaded on 1 Dec 2026 from the Noto project's official site repository
(`https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts/…/hinted/ttf/`).

They are licensed under the **SIL Open Font License, Version 1.1**, whose full text is in
[`OFL.txt`](OFL.txt) (downloaded the same day from the Noto project's GitHub,
`notofonts/latin-greek-cyrillic`; the Devanagari fonts' copyright line added to its header, the licence
itself unchanged): free to use, embed in documents and redistribute with software, as long as the fonts
keep this copyright and licence and are not sold on their own. Without these files the PDFs fall back to the built-in fonts
and print "Rs." (`src/lib/pdf/index.ts`).
