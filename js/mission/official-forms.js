/* ============================================================================
 * TGIS Mission Control — 4 Official Forms Auto-Fill & Template Definitions
 * (js/mission/official-forms.js)
 *
 * Implements all 4 offline forms feeding TGISMissionFormCompositor:
 *  1. Airplane NOTAM Request Form   (forms/assets/notam_form_bg.jpg — CAAT-AIM-AU-201)
 *  2. UAV NOTAM Request Form        (forms/assets/notam_form_bg.jpg — CAAT-AIM-AU-201)
 *  3. VTR1 Permission Form Bangkok  (forms/assets/vtr1_bg.jpg — CAAT VT R1)
 *  4. Official Agency/Police Letter (Pure Vector A4 Thai หนังสือภายนอก)
 * ============================================================================ */
(function (global) {
  'use strict';

  const THAI_MONTHS_FULL = [
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ];
  const THAI_MONTHS_SHORT = [
    'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
  ];

  // --------------------------------------------------------------------------
  // Shared Date, Coordinate & Filename Helpers
  // --------------------------------------------------------------------------
  function parseIsoDateParts(isoStr) {
    if (!isoStr) return null;
    const m = String(isoStr).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return {
          day: String(d),
          monthFull: THAI_MONTHS_FULL[mo - 1],
          monthShort: THAI_MONTHS_SHORT[mo - 1],
          yearBE: String(y + 543),
          year2: String(y + 543).slice(-2)
        };
      }
    }
    const dt = new Date(isoStr);
    if (!isNaN(dt.getTime())) {
      const yBE = dt.getFullYear() + 543;
      return {
        day: String(dt.getDate()),
        monthFull: THAI_MONTHS_FULL[dt.getMonth()],
        monthShort: THAI_MONTHS_SHORT[dt.getMonth()],
        yearBE: String(yBE),
        year2: String(yBE).slice(-2)
      };
    }
    return null;
  }

  function getTodayThaiParts(nowDate) {
    const dt = nowDate instanceof Date ? nowDate : new Date();
    const yBE = dt.getFullYear() + 543;
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    const dow = dt.getDay();
    const mins = dt.getHours() * 60 + dt.getMinutes();
    const isOfficeHours = dow >= 1 && dow <= 5 && mins >= (8 * 60 + 30) && mins <= (16 * 60 + 30);
    return {
      day: String(dt.getDate()),
      monthFull: THAI_MONTHS_FULL[dt.getMonth()],
      monthShort: THAI_MONTHS_SHORT[dt.getMonth()],
      yearBE: String(yBE),
      year2: String(yBE).slice(-2),
      timeStr: `${hh}:${mm}`,
      isOfficeHours
    };
  }

  function formatThaiShortDate(isoStr) {
    const p = parseIsoDateParts(isoStr);
    if (!p) return String(isoStr || '');
    return `${p.day} ${p.monthShort} ${p.year2}`;
  }

  function formatThaiFullDate(isoStr) {
    const p = parseIsoDateParts(isoStr);
    if (!p) return String(isoStr || '');
    return `${p.day} ${p.monthFull} ${p.yearBE}`;
  }

  function toCompactDms(dd, isLat) {
    if (global.TGISNotam && typeof global.TGISNotam.ddToCompactDms === 'function') {
      return global.TGISNotam.ddToCompactDms(dd, isLat);
    }
    const dir = isLat ? (dd >= 0 ? 'N' : 'S') : (dd >= 0 ? 'E' : 'W');
    const abs = Math.abs(Number(dd) || 0);
    let deg = Math.floor(abs);
    const minDec = (abs - deg) * 60;
    let min = Math.floor(minDec);
    let sec = (minDec - min) * 60;
    if (Number(sec.toFixed(2)) >= 60) {
      sec = 0; min += 1;
      if (min >= 60) { min = 0; deg += 1; }
    }
    return `${String(deg).padStart(isLat ? 2 : 3, '0')}${String(min).padStart(2, '0')}${sec.toFixed(2).padStart(5, '0')}${dir}`;
  }

  function sanitizeBaseName(raw, fallback) {
    if (global.TGISNotam && typeof global.TGISNotam.sanitizeFilename === 'function') {
      return global.TGISNotam.sanitizeFilename(raw, fallback);
    }
    return String(raw || '').trim().replace(/[\s/\\:*?"<>|]+/g, '_') || fallback || 'TGIS_Form';
  }

  // --------------------------------------------------------------------------
  // Shared NOTAM Field Map (Exact 2484x3511 coords from airplane_notam_form.html & notam_form.html)
  // --------------------------------------------------------------------------
  function buildNotamFieldDefinitions(isUav) {
    return [
      { id: 'topDay', label: 'วันที่กรอก (วัน)', x: 1130, y: 402, w: 100, h: 58, fontSize: 55, align: 'center' },
      { id: 'topMonth', label: 'วันที่กรอก (เดือน)', x: 1320, y: 402, w: 220, h: 58, fontSize: 55, align: 'center' },
      { id: 'topYear', label: 'วันที่กรอก (พ.ศ.)', x: 1645, y: 402, w: 150, h: 58, fontSize: 55, align: 'center' },
      { id: 'topTime', label: 'เวลาที่กรอก', x: 1895, y: 402, w: 150, h: 58, fontSize: 55, align: 'center' },

      { id: 'chkOfficeHrs', type: 'checkbox', label: '1.1 ในเวลาราชการ (08:30 - 16:30 น.)', x: 461, y: 560, size: 45 },
      { id: 'chkAfterHrs', type: 'checkbox', label: '1.2 นอกเวลาราชการและวันหยุดราชการ', x: 461, y: 779, size: 45 },

      { id: 'chkOtherOrg', type: 'checkbox', label: '2. หน่วยงานผู้แจ้ง: อื่นๆ', x: 1059, y: 1089, size: 45 },
      { id: 'orgName', label: 'ชื่อหน่วยงานผู้แจ้ง', x: 1450, y: 1080, w: 650, h: 58, fontSize: 55, align: 'left' },

      { id: 'chkNewNotam', type: 'checkbox', label: '3. ออกประกาศใหม่', x: 1060, y: 1178, size: 45 },
      { id: 'chkReplaceNotam', type: 'checkbox', label: '3. ออกประกาศทดแทน', x: 1060, y: 1243, size: 45 },
      { id: 'chkCancelNotam', type: 'checkbox', label: '3. ออกประกาศยกเลิก', x: 1060, y: 1370, size: 45 },

      { id: 'missionType', label: '4. ภารกิจ/กิจกรรม', x: 715, y: 1508, w: 1350, h: 58, fontSize: 55, align: 'left' },

      { id: 'location1', label: '5. สถานที่ปฏิบัติงาน (บรรทัด 1)', x: 1105, y: 1720, w: 1000, h: 58, fontSize: 55, align: 'left' },
      {
        id: 'location2',
        label: '5. สถานที่ปฏิบัติงาน (บรรทัด 2)',
        x: isUav ? 1105 : 300,
        y: 1787,
        w: isUav ? 1000 : 1800,
        h: 58,
        fontSize: 55,
        align: 'left'
      },

      { id: 'latInput', label: '6. จุดพิกัด เส้นรุ้ง (Latitude)', x: 750, y: 1877, w: 450, h: 58, fontSize: 55, align: 'center' },
      { id: 'lngInput', label: '6. จุดพิกัด เส้นแวง (Longitude)', x: 1595, y: 1877, w: 450, h: 58, fontSize: 55, align: 'center' },

      { id: 'altitudeFt', label: '7. ความสูง (ft)', x: 535, y: 2037, w: 350, h: 58, fontSize: 55, align: 'center' },
      { id: 'radiusNm', label: '8. รัศมี (NM)', x: 1440, y: 2037, w: 300, h: 58, fontSize: 55, align: 'center' },

      { id: 'sDay', label: '9. วันเริ่มต้น', x: 970, y: 2124, w: 100, h: 58, fontSize: 55, align: 'center' },
      { id: 'sMonth', label: '9. เดือนเริ่มต้น', x: 1205, y: 2124, w: 250, h: 58, fontSize: 55, align: 'center' },
      { id: 'sYear', label: '9. พ.ศ. เริ่มต้น', x: 1550, y: 2124, w: 180, h: 58, fontSize: 55, align: 'center' },
      { id: 'sTime', label: '9. เวลาเริ่มต้น', x: 1930, y: 2124, w: 150, h: 58, fontSize: 55, align: 'center' },

      { id: 'eDay', label: '9. วันสิ้นสุด', x: 970, y: 2190, w: 100, h: 58, fontSize: 55, align: 'center' },
      { id: 'eMonth', label: '9. เดือนสิ้นสุด', x: 1205, y: 2190, w: 250, h: 58, fontSize: 55, align: 'center' },
      { id: 'eYear', label: '9. พ.ศ. สิ้นสุด', x: 1550, y: 2190, w: 180, h: 58, fontSize: 55, align: 'center' },
      { id: 'eTime', label: '9. เวลาสิ้นสุด', x: 1930, y: 2190, w: 150, h: 58, fontSize: 55, align: 'center' },

      { id: 'periodText', label: 'ช่วงเวลา (กรณีเวลาไม่ต่อเนื่อง)', x: 1250, y: 2259, w: 850, h: 58, fontSize: 55, align: 'left' },

      { id: 'coordName', label: '10. ชื่อผู้ประสานงาน', x: 750, y: 2341, w: 650, h: 58, fontSize: 55, align: 'left' },
      { id: 'coordPhone', label: '10. โทรศัพท์ผู้ประสานงาน', x: 1530, y: 2341, w: 450, h: 58, fontSize: 55, align: 'left' },
      { id: 'coordPosition', label: '10. ตำแหน่งผู้ประสานงาน', x: 750, y: 2411, w: 650, h: 58, fontSize: 55, align: 'left' },
      { id: 'coordAgency', label: '10. หน่วยงานผู้ประสานงาน', x: 1615, y: 2411, w: 380, h: 58, fontSize: 55, align: 'left' },

      { id: 'chkConsent', type: 'checkbox', label: 'ความยินยอมเปิดเผยข้อมูล (เฉพาะบั้งไฟ)', x: 300, y: 2500, size: 45 },

      { id: 'emergName', label: '11. กรณีฉุกเฉินติดต่อ', x: 750, y: 2592, w: 650, h: 58, fontSize: 55, align: 'left' },
      { id: 'emergPhone', label: '11. โทรศัพท์ฉุกเฉิน', x: 1520, y: 2592, w: 450, h: 58, fontSize: 55, align: 'left' },

      { id: 'detailLine1', label: '12. รายละเอียดเพิ่มเติม (บรรทัด 1)', x: 700, y: 2684, w: 1350, h: 58, fontSize: 55, align: 'left' },
      { id: 'detailLine2', label: '12. พิกัดขอบเขต (บรรทัด 2)', x: 400, y: 2750, w: 1650, h: 58, fontSize: 52, align: 'left' },
      { id: 'detailLine3', label: '12. พิกัดขอบเขต (บรรทัด 3)', x: 400, y: 2815, w: 1650, h: 58, fontSize: 52, align: 'left' },

      { id: 'signName', label: 'ลงชื่อ', x: 1572, y: 2957, w: 500, h: 58, fontSize: 55, align: 'left' },
      { id: 'signFullName', label: 'ชื่อตัวบรรจง (ในวงเล็บ)', x: 1550, y: 3024, w: 500, h: 58, fontSize: 55, align: 'center' },
      { id: 'signPosition', label: 'ตำแหน่งผู้ลงชื่อ', x: 1577, y: 3092, w: 380, h: 58, fontSize: 55, align: 'left' },
      { id: 'signPhone', label: 'โทร. ผู้ลงชื่อ', x: 1630, y: 3158, w: 380, h: 58, fontSize: 55, align: 'left' }
    ];
  }

  // --------------------------------------------------------------------------
  // Form 1: Airplane NOTAM Request Form
  // --------------------------------------------------------------------------
  function buildAirplaneNotamSpec(payload) {
    const p = payload || {};
    const today = getTodayThaiParts(p.now);
    const sDate = parseIsoDateParts(p.startDate);
    const eDate = parseIsoDateParts(p.endDate || p.startDate);
    const coord = p.coordinator || {};
    const emerg = p.emergency || {};
    const air = p.airResult || {};

    // Build 4-corner closed loop in compact ICAO DMS (NW - NE - SE - SW - NW), 2 points per line
    let line2 = '';
    let line3 = '';
    if (Array.isArray(air.corners) && air.corners.length >= 4) {
      const closed = [air.corners[0], air.corners[1], air.corners[2], air.corners[3], air.corners[0]];
      const pts = closed.map((c) => `${toCompactDms(c.latDd, true)} ${toCompactDms(c.lonDd, false)}`);
      const sep = ' -  ';
      line2 = `พิกัด ${pts.slice(0, 2).join(sep)} -`;
      line3 = pts.slice(2).join(sep);
    }

    const rawSheets = Array.isArray(p.selectedSheets) && p.selectedSheets.length
      ? p.selectedSheets
      : (Array.isArray(air.sheets) ? air.sheets : []);
    const sheetsStr = rawSheets.join(', ');
    const det1 = sheetsStr ? `พื้นที่ปฏิบัติภารกิจ ระวาง L7018: ${sheetsStr}` : 'พื้นที่ปฏิบัติภารกิจ ระวาง L7018';
    const baseName = sanitizeBaseName(p.projectName || air.safeName || 'NOTAM_A01', 'NOTAM_A01');

    return {
      id: 'airplane-notam',
      title: 'Airplane NOTAM Request Form',
      subtitle: 'CAAT-AIM-AU-201 · A4 Offline Canvas PDF',
      filenameBase: `${baseName}_NOTAM_Form`,
      bgImage: './forms/assets/notam_form_bg.jpg',
      fields: buildNotamFieldDefinitions(false),
      values: {
        topDay: today.day,
        topMonth: today.monthFull,
        topYear: today.yearBE,
        topTime: today.timeStr,
        chkOfficeHrs: today.isOfficeHours,
        chkAfterHrs: !today.isOfficeHours,
        chkOtherOrg: true,
        orgName: 'กรมแผนที่ทหาร',
        chkNewNotam: true,
        chkReplaceNotam: false,
        chkCancelNotam: false,
        missionType: 'บินสำรวจและถ่ายภาพทางอากาศ',
        location1: p.location && p.location !== '-' ? p.location : '',
        location2: '',
        latInput: '',
        lngInput: '',
        altitudeFt: '0 - 7000',
        radiusNm: '',
        sDay: sDate ? sDate.day : '',
        sMonth: sDate ? sDate.monthFull : '',
        sYear: sDate ? sDate.yearBE : '',
        sTime: p.startTime || '08:00',
        eDay: eDate ? eDate.day : '',
        eMonth: eDate ? eDate.monthFull : '',
        eYear: eDate ? eDate.yearBE : '',
        eTime: p.endTime || '17:00',
        periodText: 'DAILY',
        coordName: coord.name || '',
        coordPhone: coord.num || '',
        coordPosition: coord.position || '',
        coordAgency: 'กรมแผนที่ทหาร',
        chkConsent: false,
        emergName: emerg.name || '',
        emergPhone: emerg.num || '',
        detailLine1: det1,
        detailLine2: line2,
        detailLine3: line3,
        signName: coord.name || '',
        signFullName: coord.name2 || coord.name || '',
        signPosition: coord.position || '',
        signPhone: coord.num || ''
      }
    };
  }

  // --------------------------------------------------------------------------
  // Form 2: UAV NOTAM Request Form
  // --------------------------------------------------------------------------
  function buildUavNotamSpec(payload) {
    const p = payload || {};
    const today = getTodayThaiParts(p.now);
    const sDate = parseIsoDateParts(p.startDate);
    const eDate = parseIsoDateParts(p.endDate || p.startDate);
    const coord = p.coordinator || {};
    const emerg = p.emergency || {};
    const uav = p.uavResult || {};

    let latDms = '';
    let lngDms = '';
    if (Array.isArray(uav.centroid) && uav.centroid.length >= 2) {
      latDms = toCompactDms(uav.centroid[1], true);
      lngDms = toCompactDms(uav.centroid[0], false);
    }

    let line2 = '';
    let line3 = '';
    if (Array.isArray(uav.bufferCoords) && uav.bufferCoords.length >= 3) {
      const pts = uav.bufferCoords.map((c) => `${toCompactDms(c[1], true)} ${toCompactDms(c[0], false)}`);
      const splitAt = Math.min(3, Math.ceil(pts.length / 2));
      const sep = ' -  ';
      const firstHalf = pts.slice(0, splitAt);
      const secondHalf = pts.slice(splitAt);
      line2 = `พิกัด ${firstHalf.join(sep)}${secondHalf.length ? ' -' : ''}`;
      line3 = secondHalf.join(sep);
    }

    const loc = p.location && p.location !== '-' ? p.location : '';
    const det1 = loc ? `พื้นที่ปฏิบัติภารกิจ ${loc}` : 'พื้นที่ปฏิบัติภารกิจ';
    const baseName = sanitizeBaseName(p.projectName || 'UAV_Mission_01', 'UAV_Mission_01');

    return {
      id: 'uav-notam',
      title: 'UAV NOTAM Request Form',
      subtitle: 'CAAT-AIM-AU-201 · A4 Offline Canvas PDF',
      filenameBase: `${baseName}_UAV_NOTAM_Form`,
      bgImage: './forms/assets/notam_form_bg.jpg',
      fields: buildNotamFieldDefinitions(true),
      values: {
        topDay: today.day,
        topMonth: today.monthFull,
        topYear: today.yearBE,
        topTime: today.timeStr,
        chkOfficeHrs: today.isOfficeHours,
        chkAfterHrs: !today.isOfficeHours,
        chkOtherOrg: true,
        orgName: 'กรมแผนที่ทหาร',
        chkNewNotam: true,
        chkReplaceNotam: false,
        chkCancelNotam: false,
        missionType: 'บินสำรวจและถ่ายภาพทางอากาศ (UAV)',
        location1: loc,
        location2: 'และพื้นที่ใกล้เคียง',
        latInput: latDms,
        lngInput: lngDms,
        altitudeFt: '50 - 1500',
        radiusNm: '',
        sDay: sDate ? sDate.day : '',
        sMonth: sDate ? sDate.monthFull : '',
        sYear: sDate ? sDate.yearBE : '',
        sTime: p.startTime || '08:00',
        eDay: eDate ? eDate.day : '',
        eMonth: eDate ? eDate.monthFull : '',
        eYear: eDate ? eDate.yearBE : '',
        eTime: p.endTime || '17:00',
        periodText: 'DAILY',
        coordName: coord.name || '',
        coordPhone: coord.num || '',
        coordPosition: coord.position || '',
        coordAgency: 'กรมแผนที่ทหาร',
        chkConsent: false,
        emergName: emerg.name || '',
        emergPhone: emerg.num || '',
        detailLine1: det1,
        detailLine2: line2,
        detailLine3: line3,
        signName: coord.name || '',
        signFullName: coord.name2 || coord.name || '',
        signPosition: coord.position || '',
        signPhone: coord.num || ''
      }
    };
  }

  // --------------------------------------------------------------------------
  // Form 3: VTR1 Permission Form (Bangkok VT R1)
  // Exact 2484x3511 reference coordinates ported 1:1 from vtr1.html
  // --------------------------------------------------------------------------
  function buildVtr1Spec(payload) {
    const p = payload || {};
    const today = getTodayThaiParts(p.now);
    const coord = p.coordinator || {};
    const vtr1 = p.vtr1 || {};

    let flightDateText = '';
    if (p.startDate && p.endDate && p.startDate !== p.endDate) {
      flightDateText = `${formatThaiShortDate(p.startDate)} ถึง ${formatThaiShortDate(p.endDate)}`;
    } else if (p.startDate) {
      flightDateText = formatThaiShortDate(p.startDate);
    }
    const startT = String(p.startTime || '08:00').replace(/\s*น\.$/, '').trim();
    const endT = String(p.endTime || '17:00').replace(/\s*น\.$/, '').trim();
    const flightTimeText = `${startT} - ${endT}`;
    const baseName = sanitizeBaseName(p.projectName || 'UAV_Mission_01', 'UAV_Mission_01');

    return {
      id: 'vtr1',
      title: 'VTR1 Permission Form (Bangkok)',
      subtitle: 'CAAT VT R1 Bangkok City · A4 Offline Canvas PDF',
      filenameBase: `${baseName}_VTR1_Form`,
      bgImage: './forms/assets/vtr1_bg.jpg',
      fields: [
        // 1. ผู้แจ้งข้อมูล
        { id: 'reporterName', label: '1. ชื่อ-นามสกุล ผู้แจ้งข้อมูล', x: 550, y: 707, w: 1500, h: 55, fontSize: 52, align: 'left' },

        // 2. ผู้บังคับหรือปล่อยอากาศยาน
        { id: 'opNo', label: '2. ลำดับ', x: 232, y: 927, w: 120, h: 55, fontSize: 52, align: 'center' },
        { id: 'opName', label: '2. ชื่อ-นามสกุล ผู้บังคับฯ', x: 410, y: 927, w: 570, h: 55, fontSize: 52, align: 'left' },
        { id: 'opReg', label: '2. เลขหนังสือการขึ้นทะเบียนฯ', x: 1040, y: 927, w: 530, h: 55, fontSize: 52, align: 'center' },
        { id: 'opEmail', label: '2. E-mail address', x: 1605, y: 927, w: 364, h: 55, fontSize: 48, align: 'center' },
        { id: 'opPhone', label: '2. หมายเลขโทรศัพท์', x: 1980, y: 927, w: 290, h: 55, fontSize: 50, align: 'center' },

        // 3. รายละเอียดอากาศยาน
        { id: 'droneNo', label: '3. ลำดับ', x: 232, y: 1272, w: 120, h: 55, fontSize: 52, align: 'center' },
        { id: 'droneBrand', label: '3. ยี่ห้อ', x: 390, y: 1272, w: 320, h: 55, fontSize: 52, align: 'center' },
        { id: 'droneModel', label: '3. รุ่น', x: 770, y: 1272, w: 785, h: 55, fontSize: 52, align: 'center' },
        { id: 'droneWeight', label: '3. น้ำหนัก', x: 1630, y: 1272, w: 250, h: 55, fontSize: 52, align: 'center' },
        { id: 'droneSN', label: '3. เลขหมายชุดอากาศยาน (S/N)', x: 1910, y: 1272, w: 360, h: 55, fontSize: 50, align: 'center' },

        // 4. วัน เวลา สถานที่ และความสูง
        { id: 'flightNo', label: '4. ลำดับ', x: 232, y: 1656, w: 120, h: 55, fontSize: 52, align: 'center' },
        { id: 'flightDate', label: '4. วันที่ทำการบิน', x: 380, y: 1656, w: 300, h: 55, fontSize: 50, align: 'center' },
        { id: 'flightTime', label: '4. เวลาทำการบิน', x: 697, y: 1656, w: 233, h: 55, fontSize: 50, align: 'center' },
        { id: 'flightLocation', label: '4. สถานที่ทำการบิน', x: 950, y: 1656, w: 900, h: 55, fontSize: 50, align: 'left' },
        { id: 'flightMaxAlt', label: '4. ความสูง (เมตร)', x: 1910, y: 1656, w: 350, h: 55, fontSize: 50, align: 'center' },

        // 5. เอกสารหลักฐานที่แนบมา
        { id: 'chkAtt1', type: 'checkbox', label: 'สำเนาหนังสือการขึ้นทะเบียนผู้บังคับฯ', x: 218, y: 1998, size: 45 },
        { id: 'chkAtt2', type: 'checkbox', label: 'สำเนากรมธรรม์ประกันภัยอากาศยาน', x: 218, y: 2073, size: 45 },
        { id: 'chkAtt3', type: 'checkbox', label: 'แผนที่หรือตำแหน่งแสดงสถานที่ทำการบิน', x: 218, y: 2148, size: 45 },
        { id: 'chkAtt4', type: 'checkbox', label: 'หนังสืออนุญาตจากผู้รับผิดชอบพื้นที่หวงห้ามเฉพาะ', x: 218, y: 2223, size: 45 },
        { id: 'chkAtt5', type: 'checkbox', label: 'หนังสืออนุญาตจากสนามบิน (ภายใน 9 กม.)', x: 218, y: 2298, size: 45 },
        { id: 'chkAtt6', type: 'checkbox', label: 'เอกสารอื่น (ถ้ามี)', x: 218, y: 2448, size: 45 },
        { id: 'otherDoc1', label: 'เอกสารอื่น (บรรทัด 1)', x: 560, y: 2450, w: 1620, h: 55, fontSize: 50, align: 'left' },
        { id: 'otherDoc2', label: 'เอกสารอื่น (บรรทัด 2)', x: 215, y: 2525, w: 1980, h: 55, fontSize: 50, align: 'left' },

        // ลายมือชื่อ & วันที่แจ้ง (3 ช่อง)
        { id: 'signName', label: 'ลายมือชื่อผู้แจ้ง', x: 450, y: 3058, w: 550, h: 55, fontSize: 52, align: 'center' },
        { id: 'signFullName', label: 'ชื่อตัวบรรจง (ในวงเล็บ)', x: 450, y: 3164, w: 550, h: 55, fontSize: 52, align: 'center' },
        { id: 'docDay', label: 'วันที่แจ้ง (วัน)', x: 1590, y: 3162, w: 100, h: 55, fontSize: 52, align: 'center' },
        { id: 'docMonth', label: 'วันที่แจ้ง (เดือนย่อ)', x: 1740, y: 3162, w: 120, h: 55, fontSize: 52, align: 'center' },
        { id: 'docYear', label: 'วันที่แจ้ง (ปี 2 หลัก)', x: 1890, y: 3162, w: 100, h: 55, fontSize: 52, align: 'center' }
      ],
      values: {
        reporterName: coord.name || '',
        opNo: '1',
        opName: coord.name || '',
        opReg: vtr1.reg || '',
        opEmail: coord.email || '',
        opPhone: coord.num || '',
        droneNo: '1',
        droneBrand: vtr1.brand || 'DJI',
        droneModel: vtr1.model || '',
        droneWeight: vtr1.weight || '1.5 กก.',
        droneSN: vtr1.sn || '',
        flightNo: '1',
        flightDate: flightDateText,
        flightTime: flightTimeText,
        flightLocation: p.location || '',
        flightMaxAlt: vtr1.maxAlt || '90 เมตร AGL',
        chkAtt1: true,
        chkAtt2: true,
        chkAtt3: false,
        chkAtt4: false,
        chkAtt5: false,
        chkAtt6: false,
        otherDoc1: '',
        otherDoc2: '',
        signName: coord.name || '',
        signFullName: coord.name2 || coord.name || '',
        docDay: today.day,
        docMonth: today.monthShort,
        docYear: today.year2
      }
    };
  }

  // --------------------------------------------------------------------------
  // Form 4: Official Agency / Police External Letter (หนังสือภายนอกมาตรฐาน)
  // Pure Vector A4 layout with clean top Garuda letterhead margin (~3.0 cm)
  // --------------------------------------------------------------------------
  function buildOfficialLetterCoordRows(uavResult) {
    const rows = [];
    if (!uavResult) return rows;
    if (Array.isArray(uavResult.centroid) && uavResult.centroid.length >= 2) {
      const [lon, lat] = uavResult.centroid;
      rows.push({
        label: 'จุดศูนย์กลาง',
        latDms: toCompactDms(lat, true),
        lonDms: toCompactDms(lon, false),
        latDd: Number(lat).toFixed(6),
        lonDd: Number(lon).toFixed(6)
      });
    }
    const buf = Array.isArray(uavResult.bufferCoords) ? uavResult.bufferCoords : [];
    const openBuf = (buf.length > 1 && buf[0][0] === buf[buf.length - 1][0] && buf[0][1] === buf[buf.length - 1][1])
      ? buf.slice(0, -1)
      : buf;
    const maxPts = Math.min(openBuf.length, 7);
    for (let i = 0; i < maxPts; i++) {
      const [lon, lat] = openBuf[i];
      rows.push({
        label: `ขอบเขตจุดที่ ${i + 1}`,
        latDms: toCompactDms(lat, true),
        lonDms: toCompactDms(lon, false),
        latDd: Number(lat).toFixed(6),
        lonDd: Number(lon).toFixed(6)
      });
    }
    return rows;
  }

  function buildOfficialLetterSpec(payload) {
    const p = payload || {};
    const today = getTodayThaiParts(p.now);
    const coord = p.coordinator || {};
    const emerg = p.emergency || {};
    const uav = p.uavResult || {};
    const off = p.official || {};
    const nearestPol = p.airspaceResult && Array.isArray(p.airspaceResult.policeStations) && p.airspaceResult.policeStations[0];

    const recipientDefault = off.recipient || (nearestPol ? `ผู้กำกับการ${nearestPol.name}` : 'ผู้กำกับการสถานีตำรวจภูธร / หัวหน้าหน่วยงานในพื้นที่');
    const purposeText = off.purpose || 'เพื่อปฏิบัติภารกิจบินสำรวจและถ่ายภาพทางอากาศ';
    const loc = p.location && p.location !== '-' ? p.location : 'พื้นที่ปฏิบัติภารกิจตามพิกัดแนบท้าย';

    const startThai = p.startDate ? formatThaiFullDate(p.startDate) : `${today.day} ${today.monthFull} ${today.yearBE}`;
    const endThai = (p.endDate && p.endDate !== p.startDate) ? formatThaiFullDate(p.endDate) : '';
    const dateRangeStr = endThai ? `ตั้งแต่วันที่ ${startThai} ถึงวันที่ ${endThai}` : `ในวันที่ ${startThai}`;
    const timeStr = `เวลา ${p.startTime || '08:00'} – ${p.endTime || '17:00'} น.`;
    const bufStr = isFinite(uav.bufferMeters) ? ` รัศมีพื้นที่ปลอดภัย (Buffer) ${uav.bufferMeters} เมตร` : '';
    const areaStr = isFinite(uav.innerAreaSqKm) ? ` พื้นที่ประมาณ ${uav.innerAreaSqKm.toFixed(2)} ตร.กม.` : '';

    const bodyPara1 =
      `        ด้วย กรมแผนที่ทหาร มีความประสงค์ขออนุญาตและแจ้งการปฏิบัติภารกิจบินสำรวจและถ่ายภาพทางอากาศ` +
      `ด้วยอากาศยานซึ่งไม่มีนักบิน (UAV) ${purposeText} ณ บริเวณ ${loc} ${dateRangeStr} ${timeStr}` +
      `${areaStr}${bufStr} ความสูงในการปฏิบัติการไม่เกิน 90 เมตร (AGL) โดยมีรายละเอียดพิกัดขอบเขตพื้นที่ปฏิบัติภารกิจดังตารางต่อไปนี้`;

    const coordLine = coord.name
      ? `${coord.name}${coord.position ? ' ตำแหน่ง ' + coord.position : ''}${coord.num ? ' หมายเลขโทรศัพท์ ' + coord.num : ''}`
      : 'เจ้าหน้าที่ผู้ประสานงาน กรมแผนที่ทหาร';
    const emergLine = (emerg.name && emerg.name !== coord.name)
      ? ` และผู้ติดต่อกรณีฉุกเฉิน ${emerg.name}${emerg.num ? ' โทรศัพท์ ' + emerg.num : ''}`
      : '';
    const bodyPara2 =
      `        ทั้งนี้ ในการปฏิบัติภารกิจดังกล่าวได้มอบหมายให้ ${coordLine}${emergLine} เป็นผู้ประสานงานและควบคุมการปฏิบัติการให้เป็นไปตามมาตรการความปลอดภัยด้านการบินและกฎหมายที่เกี่ยวข้องอย่างเคร่งครัด`;

    const coordRows = buildOfficialLetterCoordRows(uav);
    const baseName = sanitizeBaseName(p.projectName || 'UAV_Mission_01', 'UAV_Mission_01');

    // Coordinate table sits cleanly between bodyPara1 and bodyPara2
    const tableYRef = 1690;
    const rowHRef = 58;
    const tableTotalHRef = coordRows.length ? (66 + coordRows.length * rowHRef) : 0;
    const para2YRef = tableTotalHRef ? (tableYRef + tableTotalHRef + 55) : 1710;
    const closingYRef = para2YRef + 270;
    const signTopYRef = Math.min(2820, closingYRef + 140);

    return {
      id: 'official',
      title: 'Official Agency / Police Letter',
      subtitle: 'หนังสือภายนอกมาตรฐาน (เว้นที่ตราครุฑด้านบน) · A4 Offline Canvas PDF',
      filenameBase: `${baseName}_Official_Letter`,
      bgImage: null,
      coordRows,
      drawVectorLayout: (ctx, env) => {
        const { SX, SY, cal } = env;
        const dy = (cal && cal.dy) || 0;
        const fsScale = (cal && cal.fontScale) || 1.0;
        const pxLabel = (refPx) => refPx * 0.74 * fsScale * SX;

        ctx.save();
        ctx.fillStyle = '#111827';
        ctx.textBaseline = 'alphabetic';

        // Subtle printable-margin guide note (NOT drawn on paper — clean white top 3 cm for pre-printed Garuda!)

        // Fixed Thai official external letter labels (ที่ / เรื่อง / เรียน / สิ่งที่ส่งมาด้วย)
        const drawLabel = (text, xRef, yRef, refPx, bold) => {
          ctx.font = `${bold ? '700' : '400'} ${pxLabel(refPx).toFixed(2)}px "Sarabun", sans-serif`;
          ctx.textAlign = 'left';
          ctx.fillText(text, xRef * SX, (yRef + dy + 54 * 0.78) * SY);
        };

        drawLabel('ที่', 330, 520, 52, false);
        drawLabel('เรื่อง', 330, 880, 52, true);
        drawLabel('เรียน', 330, 965, 52, true);
        drawLabel('สิ่งที่ส่งมาด้วย', 330, 1050, 52, true);

        // Coordinate Table (Vector-drawn crisp Thai table)
        if (coordRows.length) {
          const tx = 330 * SX;
          const tw = 1880 * SX;
          const ty = (tableYRef + dy) * SY;
          const hdrH = 66 * SY;
          const rH = rowHRef * SY;
          const colWidths = [0.22, 0.22, 0.24, 0.16, 0.16].map((f) => tw * f);
          const headers = ['จุดพิกัด', 'ละติจูด (DMS)', 'ลองจิจูด (DMS)', 'ละติจูด (DD)', 'ลองจิจูด (DD)'];

          // Header fill
          ctx.fillStyle = '#f1f5f9';
          ctx.fillRect(tx, ty, tw, hdrH);

          // Outer & grid strokes
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(tx, ty, tw, hdrH + coordRows.length * rH);

          // Horizontal row dividers
          for (let r = 0; r <= coordRows.length; r++) {
            const ly = ty + hdrH + r * rH;
            ctx.beginPath();
            ctx.moveTo(tx, ly);
            ctx.lineTo(tx + tw, ly);
            ctx.stroke();
          }

          // Vertical column dividers
          let cx = tx;
          for (let c = 0; c < colWidths.length - 1; c++) {
            cx += colWidths[c];
            ctx.beginPath();
            ctx.moveTo(cx, ty);
            ctx.lineTo(cx, ty + hdrH + coordRows.length * rH);
            ctx.stroke();
          }

          // Header text
          ctx.fillStyle = '#0f172a';
          const hdrPx = pxLabel(42);
          const hdrFont = `700 ${hdrPx.toFixed(2)}px "Sarabun", sans-serif`;
          ctx.font = hdrFont;
          ctx.textBaseline = 'middle';
          cx = tx;
          for (let c = 0; c < headers.length; c++) {
            if (typeof env.drawAlignedText === 'function') {
              env.drawAlignedText(ctx, headers[c], cx, colWidths[c], ty + hdrH * 0.52, 'center', hdrFont, hdrPx);
            } else {
              ctx.textAlign = 'center';
              ctx.fillText(headers[c], cx + colWidths[c] * 0.5, ty + hdrH * 0.52);
            }
            cx += colWidths[c];
          }

          // Data rows
          const rowPx = pxLabel(40);
          const rowFont = `400 ${rowPx.toFixed(2)}px "Sarabun", sans-serif`;
          ctx.font = rowFont;
          ctx.fillStyle = '#111827';
          for (let r = 0; r < coordRows.length; r++) {
            const row = coordRows[r];
            const vals = [row.label, row.latDms, row.lonDms, row.latDd, row.lonDd];
            const rowMidY = ty + hdrH + r * rH + rH * 0.52;
            cx = tx;
            for (let c = 0; c < vals.length; c++) {
              if (typeof env.drawAlignedText === 'function') {
                env.drawAlignedText(ctx, vals[c], cx, colWidths[c], rowMidY, 'center', rowFont, rowPx);
              } else {
                ctx.textAlign = 'center';
                ctx.fillText(vals[c], cx + colWidths[c] * 0.5, rowMidY);
              }
              cx += colWidths[c];
            }
          }
        }

        // Signature block static scaffold
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#111827';
        const sigPx = pxLabel(50);
        const sigFont = `400 ${sigPx.toFixed(2)}px "Sarabun", sans-serif`;
        const sigBoxLeft = 1180 * SX;
        const sigBoxW = 800 * SX;
        if (typeof env.drawAlignedText === 'function') {
          env.drawAlignedText(ctx, 'ขอแสดงความนับถือ', sigBoxLeft, sigBoxW, (signTopYRef + dy + 42) * SY, 'center', sigFont, sigPx);
          env.drawAlignedText(ctx, '...................................................................', sigBoxLeft, sigBoxW, (signTopYRef + dy + 215) * SY, 'center', sigFont, sigPx);
        } else {
          ctx.textAlign = 'center';
          ctx.font = sigFont;
          const sigCenterX = 1580 * SX;
          ctx.fillText('ขอแสดงความนับถือ', sigCenterX, (signTopYRef + dy + 42) * SY);
          ctx.fillText('...................................................................', sigCenterX, (signTopYRef + dy + 215) * SY);
        }

        ctx.restore();
      },
      fields: [
        { id: 'docNo', label: 'เลขที่หนังสือ (ที่ ...)', x: 390, y: 520, w: 680, h: 56, fontSize: 52, align: 'left' },
        { id: 'agencyName', label: 'ส่วนราชการเจ้าของหนังสือ', x: 1520, y: 520, w: 700, h: 56, fontSize: 52, align: 'left' },
        { id: 'agencyAddress', label: 'ที่ตั้งส่วนราชการ', x: 1520, y: 585, w: 700, h: 54, fontSize: 48, align: 'left' },
        { id: 'docDate', label: 'วันที่ออกหนังสือ', x: 1120, y: 725, w: 720, h: 56, fontSize: 52, align: 'center' },

        { id: 'subject', label: 'เรื่อง', x: 465, y: 880, w: 1750, h: 56, fontSize: 52, align: 'left' },
        { id: 'recipient', label: 'เรียน (หน่วยงาน / สภ. / สน.)', x: 465, y: 965, w: 1750, h: 56, fontSize: 52, align: 'left' },
        { id: 'attachment', label: 'สิ่งที่ส่งมาด้วย', x: 635, y: 1050, w: 1580, h: 56, fontSize: 52, align: 'left' },

        {
          id: 'bodyPara1',
          label: 'เนื้อหาหนังสือ (ย่อหน้า 1)',
          x: 330,
          y: 1170,
          w: 1880,
          h: 470,
          fontSize: 50,
          align: 'left',
          multiline: true,
          lineHeight: 1.55,
          maxLines: 8
        },
        {
          id: 'bodyPara2',
          label: 'ผู้ประสานงานและมาตรการความปลอดภัย (ย่อหน้า 2)',
          x: 330,
          y: para2YRef,
          w: 1880,
          h: 250,
          fontSize: 50,
          align: 'left',
          multiline: true,
          lineHeight: 1.55,
          maxLines: 5
        },
        {
          id: 'closingLine',
          label: 'คำลงท้าย',
          x: 540,
          y: closingYRef,
          w: 1670,
          h: 60,
          fontSize: 50,
          align: 'left'
        },

        { id: 'signFullName', label: 'ชื่อผู้ลงนาม (ในวงเล็บ)', x: 1180, y: signTopYRef + 245, w: 800, h: 56, fontSize: 50, align: 'center' },
        { id: 'signPosition', label: 'ตำแหน่งผู้ลงนาม', x: 1180, y: signTopYRef + 315, w: 800, h: 56, fontSize: 48, align: 'center' },
        { id: 'signOrg', label: 'หน่วยงานผู้ลงนาม', x: 1180, y: signTopYRef + 385, w: 800, h: 56, fontSize: 48, align: 'center' }
      ],
      values: {
        docNo: 'กห ๐๓๐๗/',
        agencyName: 'กรมแผนที่ทหาร',
        agencyAddress: 'ถนนกัลยาณไมตรี แขวงพระบรมมหาราชวัง เขตพระนคร กทม. ๑๐๒๐๐',
        docDate: `${today.day} ${today.monthFull} ${today.yearBE}`,
        subject: 'ขออนุญาตและแจ้งการปฏิบัติภารกิจบินสำรวจและถ่ายภาพทางอากาศด้วยอากาศยานซึ่งไม่มีนักบิน (UAV)',
        recipient: recipientDefault,
        attachment: 'แผนที่แสดงขอบเขตพื้นที่ปฏิบัติภารกิจ จำนวน ๑ ชุด',
        bodyPara1,
        bodyPara2,
        closingLine: 'จึงเรียนมาเพื่อโปรดพิจารณาอนุญาต และขอขอบคุณมา ณ โอกาสนี้',
        signFullName: coord.name2 ? `( ${coord.name2} )` : (coord.name ? `( ${coord.name} )` : '( .................................................. )'),
        signPosition: coord.position || 'นายทหารปฏิบัติการ / ผู้ประสานงานภารกิจ',
        signOrg: 'กรมแผนที่ทหาร'
      }
    };
  }

  // --------------------------------------------------------------------------
  // Public Entrypoint (Called by js/mission/mc-ui.js)
  // --------------------------------------------------------------------------
  function buildFormSpec(payload) {
    const kind = (payload && payload.kind) || 'airplane-notam';
    if (kind === 'airplane-notam') return buildAirplaneNotamSpec(payload);
    if (kind === 'uav-notam') return buildUavNotamSpec(payload);
    if (kind === 'vtr1') return buildVtr1Spec(payload);
    if (kind === 'official') return buildOfficialLetterSpec(payload);
    throw new Error(`Unknown official form kind: ${kind}`);
  }

  async function openFormPreview(payload) {
    if (!global.TGISMissionFormCompositor || typeof global.TGISMissionFormCompositor.openPreviewModal !== 'function') {
      throw new Error('TGISMissionFormCompositor (form-compositor.js) is required.');
    }
    const spec = buildFormSpec(payload);
    return global.TGISMissionFormCompositor.openPreviewModal(spec);
  }

  global.TGISMissionForms = {
    THAI_MONTHS_FULL,
    THAI_MONTHS_SHORT,
    parseIsoDateParts,
    formatThaiShortDate,
    formatThaiFullDate,
    buildAirplaneNotamSpec,
    buildUavNotamSpec,
    buildVtr1Spec,
    buildOfficialLetterSpec,
    buildFormSpec,
    openFormPreview
  };
})(typeof window !== 'undefined' ? window : globalThis);
