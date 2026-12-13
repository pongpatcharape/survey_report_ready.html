# คู่มือใช้งานและ Build แอป TGIS Studio (PC Windows + iPad PWA)

โปรเจกต์นี้ใช้ **โค้ดเว็บชุดเดียว (`index.html`, `flight-index.html`, `js/`, `vendor/`)** ทำงานได้ทั้ง 2 รูปแบบโดยไม่ต้องเขียนโค้ดซ้ำและไม่มีค่าใช้จ่าย (฿0):

---

## 1. ฝั่ง PC (Windows Desktop App เต็มรูปแบบ — โฟลเดอร์ `desktop/`)

### คำสั่งใช้งาน (รันในโฟลเดอร์ `desktop/`)
> หาก PowerShell แจ้งเตือนเรื่อง Execution Policy ให้ใช้ `npm.cmd` แทน `npm`

```powershell
cd desktop

# 1) ติดตั้งแพ็กเกจ (ทำครั้งแรกครั้งเดียว)
npm.cmd install

# 2) เปิดทดลองรันแอปเดสก์ท็อปทันที (แก้โค้ดเว็บแล้วกด Ctrl+R เห็นผลเลย)
npm.cmd run dev

# 3) สร้างไฟล์ Portable .exe ก้อนเดียว (ส่งให้เพื่อนในแผนกเปิดได้ทันที ไม่ต้องขอสิทธิ์ Admin)
npm.cmd run build:portable

# 4) สร้างตัวติดตั้ง Setup .exe (มีชอร์ตคัต Desktop/Start Menu + ดับเบิลคลิกไฟล์ .geojson/.kml/.gpkg เปิดได้)
npm.cmd run build:installer
```

ไฟล์ `.exe` ที่สร้างเสร็จจะอยู่ใน **`desktop/dist/`**:
- `TGIS-Studio-Portable-1.0.0.exe` — แจกจ่ายง่ายที่สุด ก๊อปปี้ไปวางที่ไหนก็ดับเบิลคลิกเปิดได้เลย
- `TGIS-Studio-Setup-1.0.0.exe` — ตัวติดตั้งมาตรฐานบน Windows

### ฟีเจอร์พิเศษที่เพิ่มขึ้นมาบน PC Desktop App
- **ออฟไลน์ 100% ตั้งแต่ครั้งแรกที่เปิด:** รวมฟอนต์ (`Inter`, `Sarabun`, `Material Symbols`), `sql.js` (GeoPackage WASM), `polygon-clipping`, `province.json`, และ `index_l7018.json` ไว้ใน `.exe` แล้ว
- **ทำงาน 2 จอพร้อมกันได้:** กดเมนู `File → Open Flight Index Studio (2nd Window)` หรือกด `Ctrl + คลิก` ที่ปุ่ม Flight Index เพื่อเปิดเป็นหน้าต่างแยก
- **บันทึกไฟล์ลงฮาร์ดดิสก์โดยตรง:** ทุกการ Export (GeoJSON, Shapefile ZIP, KML/KMZ, GPX, GeoPackage, NOTAM, CSV, JPG) เปิดหน้าต่าง Save Dialog ของ Windows โดยตรง
- **Export PDF คมชัดจาก Print Layout:** ปุ่ม PDF (หรือ `Ctrl+P`) ใน Flight Index Studio บันทึกเป็นไฟล์ `.pdf` ลงเครื่องได้ทันที รองรับ A4, A3 และขนาด Custom
- **Auto Web-Sync (อัปเดตตามเว็บอัตโนมัติ):** ไปที่เมนู `Help → Set Web Update URL (Auto Web-Sync)...` แล้ววางลิงก์เว็บหลัก (เช่น GitHub Pages) แอป `.exe` จะตรวจและโหลดโค้ดเว็บเวอร์ชันใหม่มาเก็บใน `%APPDATA%\TGIS Studio\web-cache\` อัตโนมัติเมื่อต่อเน็ต (หากต้องการฝัง URL ค่าเริ่มต้นลง `.exe` เลย ให้ใส่ในช่อง `"tgisWebSyncUrl"` ใน `desktop/package.json` ก่อนสั่ง Build)
- **ข้อมูลไม่หายเมื่ออัปเดตเวอร์ชัน:** โปรเจกต์ใน IndexedDB และโปรไฟล์ Cloud Hub ถูกเก็บไว้อย่างปลอดภัยที่ `%APPDATA%\TGIS Studio` (เข้าดูได้จากเมนู `File → Open App Data Folder`)

---

## 2. ฝั่ง iPad (Pro PWA ออฟไลน์ 100% — ฟรี ฿0 ไม่ต้องใช้ Mac)

1. อัปโหลดโฟลเดอร์หลัก (`index.html`, `flight-index.html`, `manifest.json`, `sw.js`, `js/`, `vendor/`, `icons/`, `cloud/`, `province.json`, `index_l7018.json`, `logo.png`) ขึ้น **GitHub Pages** หรือเซิร์ฟเวอร์ HTTPS (ไม่ต้องอัปโหลดโฟลเดอร์ `desktop/`)
2. เปิดลิงก์ด้วย **Safari บน iPad**
3. แตะปุ่ม **Share (สี่เหลี่ยมมีลูกศรชี้ขึ้น)** → เลือก **เพิ่มลงหน้าจอโฮม (Add to Home Screen)** → กด **เพิ่ม (Add)**
4. เปิดแอปจากไอคอน **TGIS Studio** บนหน้าจอโฮมครั้งแรกขณะมีเน็ต เพื่อให้ Service Worker แคชไฟล์ทั้งหมด (รวมฟอนต์ + WASM + ข้อมูลจังหวัด/ระวาง L7018)
5. หลังจากนั้นสามารถเปิดใช้งานแบบ **Offline** ได้เต็มรูปแบบ และเมื่อคุณอัปเดตโค้ดบนเว็บ แอปจะแจ้งเตือนให้กด **"รีโหลดอัปเดต"** อัตโนมัติครับ
