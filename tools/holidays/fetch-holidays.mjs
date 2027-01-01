// 공휴일 데이터 갱신 스크립트 (Malkkeum-Releases 저장소의 자동 작업에서 실행됩니다. Node 20+)
//
// 공공데이터포털 "한국천문연구원 특일 정보"(getRestDeInfo)에서 올해·내년 공휴일을 받아
// 말끔 앱이 읽는 holidays.json 형식으로 저장합니다. 실패하거나 결과가 이상하면
// 기존 holidays.json을 절대 덮어쓰지 않고(앱은 자체 계산값으로 동작) 오류로 끝납니다.
//
// 환경변수: HOLIDAY_API_KEY(필수, 저장소 시크릿). 선택: OUT_FILE(기본 holidays.json), YEARS(예: "2027,2028")
import { readFile, writeFile } from 'node:fs/promises';

const ENDPOINT = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo';
const OUT_FILE = process.env.OUT_FILE || 'holidays.json';
const MIN_PER_YEAR = 10; // 정상적인 한 해는 최소 이 정도(신정·설·삼일절 … 성탄절)는 됩니다.

// 정부 데이터의 이름을 화면에 쓰기 좋게 다듬습니다(예: "1월1일"→"신정", "대체공휴일(설날)"→"설날 대체공휴일").
export function normalizeName(raw) {
  const name = String(raw || '').trim();
  if (/^1월\s*1일$/.test(name)) return '신정';
  if (name === '기독탄신일') return '성탄절';
  const sub = name.match(/^대체공휴일\((.+)\)$/);
  if (sub) return `${normalizeName(sub[1])} 대체공휴일`;
  return name;
}

export function classify(name) {
  if (/대체/.test(name)) return 'substitute';
  if (/임시|선거|투표/.test(name)) return 'temporary';
  return 'holiday';
}

// API 응답 item → 앱 형식. isHoliday가 'Y'인 날만 씁니다. 같은 날짜가 여러 번 오면 이름을 " · "로 합칩니다.
export function toEntries(items) {
  const byDate = new Map();
  for (const it of items) {
    if (!it || it.isHoliday !== 'Y') continue;
    const loc = String(it.locdate || '');
    if (!/^\d{8}$/.test(loc)) continue;
    const date = `${loc.slice(0, 4)}-${loc.slice(4, 6)}-${loc.slice(6, 8)}`;
    const name = normalizeName(it.dateName);
    if (!name) continue;
    const prev = byDate.get(date);
    byDate.set(date, prev ? { ...prev, name: prev.name.includes(name) ? prev.name : `${prev.name} · ${name}`.slice(0, 20) } : { date, name: name.slice(0, 20), kind: classify(name) });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

function asArray(v) {
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

async function fetchYear(year, key) {
  const url = `${ENDPOINT}?serviceKey=${encodeURIComponent(key)}&solYear=${year}&numOfRows=100&pageNo=1&_type=json`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${year}: HTTP ${res.status}`);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${year}: JSON이 아닌 응답(키/요청 오류 가능): ${text.slice(0, 120)}`); }
  const code = data?.response?.header?.resultCode;
  if (code !== '00') throw new Error(`${year}: API 오류 ${code} ${data?.response?.header?.resultMsg || ''}`);
  return toEntries(asArray(data.response.body?.items?.item));
}

export function buildFile(years, existing) {
  const next = { updatedAt: '', years: { ...(existing?.years || {}) } };
  for (const [y, list] of Object.entries(years)) next.years[y] = list;
  return next;
}

async function main() {
  const key = process.env.HOLIDAY_API_KEY;
  if (!key) throw new Error('HOLIDAY_API_KEY가 없습니다(저장소 시크릿 설정 필요).');
  const now = new Date();
  const years = (process.env.YEARS || `${now.getUTCFullYear()},${now.getUTCFullYear() + 1}`).split(',').map((s) => s.trim());

  const fetched = {};
  for (const y of years) {
    const list = await fetchYear(y, key);
    if (list.length < MIN_PER_YEAR) throw new Error(`${y}: 공휴일이 ${list.length}건뿐이라 이상해서 중단합니다(기존 파일 유지).`);
    fetched[y] = list;
    console.log(`${y}: ${list.length}건`);
  }

  let existing = null;
  try { existing = JSON.parse(await readFile(OUT_FILE, 'utf8')); } catch { /* 처음이면 없음 */ }
  const next = buildFile(fetched, existing);
  // 내용이 같으면 updatedAt만 바뀌는 불필요한 커밋을 만들지 않습니다.
  if (existing && JSON.stringify(existing.years) === JSON.stringify(next.years)) {
    console.log('변경 없음');
    return;
  }
  next.updatedAt = new Date().toISOString();
  await writeFile(OUT_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  console.log(`${OUT_FILE} 갱신`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
