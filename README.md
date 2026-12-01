# True Link Token Desk

Customers scan a QR code, enter their name, mobile and email, and reception sends back a token number that appears on the customer's phone.

| Page | Who | What |
|---|---|---|
| `/queue.html` | Customer (opened from the QR code) | Details form, waiting screen, big token pop-up, review pop-up |
| `/reception.html` | Reception (password protected) | See customers, copy details into the ERP, send the token |
| `/qr.html` | Reception | Printable QR poster for the desk |

After the customer presses **Exit** on the token pop-up, they get a button to the review page:
https://truelink-review.netlify.app/customer (change it in one place: `REVIEW` in `public/queue.html`).
The token stays viewable on the page for 4 hours.

## Icon and QR poster

- The True Link logo is the browser-tab / home-screen icon on every page (`public/favicon.ico`, `favicon-32.png`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`, `site.webmanifest`). All are transparent except the iPhone home-screen icon, which gets a white background because iPhones paint transparency black. To change the icon, replace `logo-icon.png` and these files.
- `/qr.html` is a printable poster (English + Arabic) with the logo in the middle of the QR code. **Print A5** (default, 148 × 210 mm) and **Print A4** each fit exactly one sheet; choose the same paper size in the print dialog, or Save as PDF for a print shop. **Download QR (PNG)** gives the code alone at 1400 px. The three corner squares of a QR code must stay square-edged or scanners cannot read it, so only the dots are rounded.

## Eid Al Etihad artwork

The token pop-up shows the Eid Al Etihad artwork (`public/eid-al-etihad.png`, transparent background, English and Arabic in the image itself) on **1 to 3 December 2026, UAE time**, then removes itself. To change the dates edit `WISH_FROM` and `WISH_TO` near the top of the script in `public/queue.html`; to switch it off set `WISH_TO` to `"2000-01-01"`; for another occasion replace the PNG and the dates. In dark mode the dark ink is shown in light colour automatically.

## Reports

Reception opens **Reports** (`/report.html`) for a date-wise report: choose From and To dates (or Today, Yesterday, Last 7 days, This month, Last month), then see summary cards, a day-by-day table and every request with **date, time requested, time the token was sent, wait time, token, customer, mobile and email**. Click a day to see only that day, filter by status or search, **Download Excel (CSV)** (opens correctly in Excel, Arabic included) or **Print** (A4 landscape). All dates and times are in **UAE time**, whatever the computer's own clock says. The reception dashboard also shows the full date and time for each request.

- Every request is written to a permanent history log (separate from the live queue, which is still cleared after 24 hours). History starts from the day this version is deployed; requests still in the live queue at that moment are added the first time the report is opened.
- One report covers up to 62 days and 5,000 requests. For long periods, download month by month.
- The report contains customer details. Set `RECEPTION_PASSWORD` in Netlify to protect it; without a password the page shows a warning.

## Sounds & voice

Reception opens **Sounds & voice** (button on the dashboard) to set what is heard for three events: a new customer request (reception screen), token sent (reception screen), and token arrived (every customer's phone). For each one choose a **voice announcement** (default: "Token requested" / "Token arrived", English and Arabic text you can edit, speed, optional tone before the voice), a **built-in tone** (7 to choose from), **your own sound file** (MP3, WAV, OGG or M4A, up to 500 KB and 10 seconds) or **off**, plus a volume slider and Play buttons to preview. Settings are saved on the server and shared by all reception computers and customer phones (phones refresh them about once a minute).

- Voices are the text-to-speech voices built into each device or browser, so they sound different on each device. For a studio-quality AI voice, generate the two phrases with any AI voice tool and upload them as sound files.
- If a device has no voice (or the browser blocks speech), the tone is played instead, so it is never silent. An Arabic customer on a phone with no Arabic voice hears the English words.
- Uploaded files are checked by content (only real audio is accepted).

## Rules built in

- Mobile number must start with `05` and have exactly 10 digits (checked on the phone and again on the server).
- Reception sees the mobile number without the leading 0 (0501234567 is shown and copied as 501234567). The full number is still stored, and tap-to-call still dials it.
- Customer name is stored and shown in CAPITAL LETTERS; email in small letters; token numbers typed by reception in capitals.
- The form asks for the **mobile number first**. If that number has registered before, the name and email fill in automatically. The email is shown partly hidden (`a***@gmail.com`) so a stranger cannot read someone's email by typing their number; reception still receives the full email. Customers can type over any field to change it, and the change is remembered.
- Returning customers are remembered permanently (years), so they are recognised next month or next year. Only the daily queue is cleared after 24 hours. The saved list lives in the site's Netlify storage: it survives redeploys and renaming, but it is lost if the Netlify site is deleted or you create a new site from the repo.
- One customer can take more than one token: after getting a token they press **Get another token** (details are prefilled). Reception sees each request separately and is told "Request 2 of 3" for the same mobile number. A mobile number can have at most 5 requests waiting at once (`MAX_WAITING` in `api.mjs`).
- The customer's phone plays a short chime and vibrates when the token arrives (customers can switch the sound off with the 🔔 button). Vibration works on Android; iPhones do not allow web pages to vibrate. The page must stay open for the alert to work.
- Reception hears a loud 4-burst alert when a new customer arrives (use **Test sound**; click once on the page after opening it, as browsers require).

## Deploy (GitHub + Netlify, same way as the review site)

GitHub Pages alone cannot be used: this needs a small server function to store customer details and deliver tokens.

1. Create a new GitHub repository and upload everything in this folder.
2. In Netlify: **Add new site > Import an existing project > GitHub**, choose the repo, and deploy. No build command is needed.
3. In Netlify go to **Site configuration > Environment variables** and add `RECEPTION_PASSWORD` (your chosen password). Redeploy.
4. Open `https://YOUR-SITE.netlify.app/qr.html` and print it. Reception works at `/reception.html` (bookmark it).

## Settings (in `netlify/functions/api.mjs`)

- `TOKEN_HOURS = 4`: how long a customer can re-open their token.
- `QUEUE_KEEP`: customer records are deleted after 24 hours.
