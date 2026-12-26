/**
 * Lightweight zero-dependency JPEG EXIF reader (DateTimeOriginal + GPS Lat/Lon).
 * Lets ScaleID automatically extract the original capture date, time, and GPS location
 * when importing carp photos from Gallery or Google Photos.
 */

function readAscii(view, offset, length) {
  let out = '';
  for (let i = 0; i < length; i++) {
    const code = view.getUint8(offset + i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readRational(view, offset, littleEndian) {
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  return den ? num / den : 0;
}

function parseDms(view, offset, littleEndian, ref) {
  const deg = readRational(view, offset, littleEndian);
  const min = readRational(view, offset + 8, littleEndian);
  const sec = readRational(view, offset + 16, littleEndian);
  let dd = deg + min / 60 + sec / 3600;
  if (ref === 'S' || ref === 'W') dd = -dd;
  return Number.isFinite(dd) ? Math.round(dd * 100000) / 100000 : null;
}

function parseIfd(view, tiffStart, ifdOffset, littleEndian) {
  const tags = {};
  const base = tiffStart + ifdOffset;
  if (base + 2 > view.byteLength) return tags;
  const count = view.getUint16(base, littleEndian);

  for (let i = 0; i < count; i++) {
    const entry = base + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, littleEndian);
    const type = view.getUint16(entry + 2, littleEndian);
    const num = view.getUint32(entry + 4, littleEndian);
    const valueOffsetField = entry + 8;

    const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 };
    const totalBytes = (typeSizes[type] || 1) * num;
    const dataOffset = totalBytes <= 4 ? valueOffsetField : tiffStart + view.getUint32(valueOffsetField, littleEndian);
    if (dataOffset + totalBytes > view.byteLength) continue;

    if (type === 2) {
      tags[tag] = readAscii(view, dataOffset, num);
    } else if (type === 3 && num === 1) {
      tags[tag] = view.getUint16(dataOffset, littleEndian);
    } else if (type === 4 && num === 1) {
      tags[tag] = view.getUint32(dataOffset, littleEndian);
    } else if (type === 5) {
      tags[tag] = { offset: dataOffset, count: num };
    }
  }
  return tags;
}

/**
 * Extracts { date: 'YYYY-MM-DD', time: 'HH:MM', lat: number|null, lon: number|null } from a JPEG File.
 */
export async function readImageExif(file) {
  const fallback = { date: null, time: null, lat: null, lon: null };
  if (!file || typeof file.arrayBuffer !== 'function') return fallback;

  try {
    // Only need the first 192KB where JPEG EXIF APP1 header lives
    const slice = file.slice(0, 196608);
    const buf = await slice.arrayBuffer();
    const view = new DataView(buf);
    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
      return fallback;
    }

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        // APP1 EXIF segment
        if (readAscii(view, offset + 2, 4) !== 'Exif') break;
        const tiffStart = offset + 8;
        const byteOrder = view.getUint16(tiffStart, false);
        const little = byteOrder === 0x4949;
        const ifd0Offset = view.getUint32(tiffStart + 4, little);
        const ifd0 = parseIfd(view, tiffStart, ifd0Offset, little);

        let dateTimeStr = ifd0[0x0132] || null; // DateTime
        if (typeof ifd0[0x8769] === 'number') {
          const exifIfd = parseIfd(view, tiffStart, ifd0[0x8769], little);
          dateTimeStr = exifIfd[0x9003] || exifIfd[0x9004] || dateTimeStr; // DateTimeOriginal / CreateDate
        }

        let date = null;
        let time = null;
        if (typeof dateTimeStr === 'string') {
          const m = dateTimeStr.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2})/);
          if (m) {
            date = `${m[1]}-${m[2]}-${m[3]}`;
            time = `${m[4]}:${m[5]}`;
          }
        }

        let lat = null;
        let lon = null;
        if (typeof ifd0[0x8825] === 'number') {
          const gpsIfd = parseIfd(view, tiffStart, ifd0[0x8825], little);
          if (gpsIfd[0x0002] && gpsIfd[0x0004]) {
            lat = parseDms(view, gpsIfd[0x0002].offset, little, gpsIfd[0x0001] || 'N');
            lon = parseDms(view, gpsIfd[0x0004].offset, little, gpsIfd[0x0003] || 'E');
          }
        }

        return { date, time, lat, lon };
      } else if ((marker & 0xff00) !== 0xff00) {
        break;
      } else {
        const len = view.getUint16(offset, false);
        if (len < 2) break;
        offset += len;
      }
    }
  } catch {
    return fallback;
  }

  return fallback;
}
