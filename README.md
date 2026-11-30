# Chord Web — Node.js backend edition

Chord Web adalah music player berbasis HTML/CSS/JavaScript dengan server Node.js sebagai perantara API. Frontend dan API berjalan pada origin yang sama, jadi browser tidak perlu memanggil Piped/Invidious/LRCLIB secara langsung.

## Fitur

- Pencarian musik online melalui beberapa instance Piped/Invidious dengan fallback.
- Resolusi metadata lagu dan URL audio.
- Proxy audio Node.js dengan dukungan HTTP `Range` / `206 Partial Content` untuk seek pada player.
- Pencarian lirik melalui LRCLIB.
- Koleksi file audio lokal, favorit, playlist, shuffle, repeat, Media Session, dan tampilan responsif dari frontend.
- Rate limit dasar untuk endpoint API.

## Struktur folder

```text
chord-web-node/
├── public/
│   └── index.html       # Frontend Chord Web
├── .env.example         # Contoh konfigurasi server
├── .gitignore
├── package.json
├── README.md
└── server.js            # API proxy + static web server
```

## Menjalankan di komputer

Butuh Node.js 18.17 atau lebih baru.

```bash
npm install
```

Salin `.env.example` menjadi `.env` (opsional), lalu:

```bash
npm start
```

Buka `http://localhost:3000`. Jangan membuka `public/index.html` dengan `file://` dan jangan memakai preview file statis yang terpisah dari server Node.

Cek backend:

```text
http://localhost:3000/api/health
```

## Menjalankan dari Android

1. Install Node.js melalui Termux dari sumber resmi F-Droid atau GitHub.
2. Ekstrak folder proyek ke penyimpanan yang dapat diakses Termux.
3. Masuk ke folder proyek di Termux.
4. Jalankan `npm install`, lalu `npm start`.
5. Buka `http://127.0.0.1:3000` di browser HP.

Jika folder berada di shared storage, jalankan `termux-setup-storage` terlebih dahulu, lalu pindah ke folder proyek. Perintah `cd` menyesuaikan lokasi folder kamu.

## Endpoint API

| Method | Endpoint | Fungsi |
|---|---|---|
| GET | `/api/health` | Status server |
| GET | `/api/search?q=...` | Pencarian musik |
| GET | `/api/metadata/:videoId` | Metadata dan info stream |
| GET | `/api/stream/:videoId` | Menyiapkan URL audio same-origin |
| GET | `/api/stream/:videoId/audio` | Meneruskan audio, termasuk byte range |
| GET | `/api/lyrics?track_name=...&artist_name=...` | Pencarian lirik LRCLIB |

## Catatan penting

- Piped dan Invidious adalah layanan pihak ketiga, bukan API resmi YouTube Music. Instance publik bisa mati, membatasi trafik, mengganti format, atau memblokir server. Fallback membantu, tetapi tidak menjamin streaming selalu tersedia.
- Proxy hanya menghilangkan ketergantungan browser pada CORS upstream. Proxy tidak dapat memaksa penyedia upstream memberikan data jika server upstream memblokir request.
- Audio diproxy melalui server Node. Ini dapat memakai bandwidth dan trafik server yang besar. Untuk deployment publik, pertimbangkan kapasitas hosting, batas trafik, kebijakan provider, dan aturan hak cipta/platform. Gunakan konten yang kamu miliki atau berhak untuk diputar.
- URL audio pihak ketiga dapat kedaluwarsa. Backend menyimpan hasil resolusi sementara selama 4 menit dan mencoba refresh sekali jika URL ditolak.
- File audio yang diimpor dari perangkat tetap bersifat lokal dan sesi browser; file harus dipilih ulang setelah reload. File tidak diunggah ke server.
- Lirik berasal dari LRCLIB. Ketersediaan dan kecocokan lirik tidak dijamin.
- Ini proyek komunitas/eksperimental dan tidak berafiliasi dengan YouTube, Google, Piped, Invidious, atau LRCLIB.

## Troubleshooting

- `npm is not recognized`: Node.js belum terpasang atau terminal belum dimulai ulang.
- `EADDRINUSE`: port 3000 sedang dipakai. Ubah `PORT=3001` di `.env`.
- `502` dari `/api/search` atau `/api/stream`: semua instance upstream yang dicoba gagal. Coba lagi nanti; server proxy tidak bisa memperbaiki upstream yang sedang mati.
- Server hidup tetapi lagu tidak dapat diputar: buka DevTools/console browser dan lihat error request `/api/stream/<id>/audio`. Sebagian host sumber membatasi server atau format audio.


## Deploy ke Vercel

Project ini sudah disiapkan sebagai Express app yang dapat dideteksi Vercel:
`server.js` mengekspor instance Express melalui `module.exports`, sedangkan
`app.listen()` hanya dijalankan ketika file dijalankan langsung dengan Node.js.

### Cara deploy melalui GitHub (disarankan)

1. Ekstrak ZIP ini.
2. Buat repository GitHub baru, lalu upload seluruh isi folder ini.
   Pastikan `package.json` dan `server.js` berada di root repository.
3. Buka https://vercel.com/new dan import repository tersebut.
4. Biarkan Vercel mendeteksi Express. Jika tidak terdeteksi, pilih preset
   `Other`. Jangan isi Build Command atau Output Directory.
5. Klik Deploy.

Vercel menyajikan file di `public/` melalui CDN dan menjalankan Express sebagai
Vercel Function. `express.static()` tetap dipakai untuk server lokal, sedangkan
file statis produksi disajikan dari folder `public/` oleh Vercel.

### Tes setelah deploy

- `https://NAMA-PROJECT.vercel.app/` — halaman Chord Web
- `https://NAMA-PROJECT.vercel.app/api/health` — harus mengembalikan
  `{"ok":true,"service":"Chord Web API"}`

Tes pencarian:
`https://NAMA-PROJECT.vercel.app/api/search?q=lofi`

### Catatan streaming di Vercel

Endpoint audio meneruskan byte range agar seek dapat bekerja, tetapi setiap
pemutaran melewati Vercel Function. Durasi request, bandwidth/transfer, dan
batas penggunaan Functions bergantung pada paket dan konfigurasi akun Vercel.
Untuk pemakaian publik dengan banyak pendengar, audio relay dapat menghabiskan
kuota dan berisiko mencapai batas durasi. Uji beberapa lagu setelah deploy dan
pantau Usage/Logs. Gunakan hanya sumber audio dan konten yang memang boleh
kamu distribusikan.


## UI Refresh

The refreshed interface uses an original Spotify-inspired layout:
- Light theme: blue and white.
- Dark theme: black and graphite gray.
- Inline SVG icons for navigation, actions, player controls, theme switch,
  search, and empty-state artwork. No text-symbol icons are used in the UI.
- Smooth page transitions, hover/press feedback, responsive mobile navigation,
  and `prefers-reduced-motion` support.
- Theme preference is stored locally in the browser.


## Streaming-only mode

The device file import feature has been removed:
- No file picker or local audio import buttons.
- Search now shows online streaming results only.
- The Library contains saved online tracks (for example, tracks liked by the user).
- Existing locally imported entries from older browser storage are filtered out.
- Playback and lyrics continue to use the Node.js API endpoints.
