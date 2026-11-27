const REGION_NAME = /^(서울|부산|대구|인천|광주|대전|울산)(?:특별시|광역시|시)(?=\s|$)|^(세종|제주|강원|전북)(?:특별자치시|특별자치도|도)(?=\s|$)/u;
const PROVINCE_NAMES = {
  경기도: "경기",
  충청북도: "충북",
  충청남도: "충남",
  전라북도: "전북",
  전라남도: "전남",
  경상북도: "경북",
  경상남도: "경남",
};

export function cleanKoreanAddress(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .replace(/^대한민국(?:\s+|,\s*)/u, "")
    .replace(/^\d{5}\s+(?=[가-힣])/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseRoadAddress(value) {
  return parseAddressLine(value, /(?:^|\s)([가-힣A-Za-z0-9·.]+(?:로|길)(?:\s+\d+(?:번)?길)?\s*(?:지하\s*)?\d+(?:-\d+)?)(?=\s|[,()]|$)/u, "roadAddress");
}

function parseJibunAddress(value) {
  return parseAddressLine(value, /(?:^|\s)([가-힣A-Za-z0-9·.]+(?:동|읍|면|리|가)\s*(?:산\s*)?\d+(?:-\d+)?)(?=(?:번지)?(?:\s|[,()]|$))/u, "jibunAddress");
}

function parseAddressLine(value, pattern, type) {
  const address = cleanKoreanAddress(value)
    .replace(/\s*,\s*/g, " ")
    .replace(/(\d)\s*[-‐‑‒–—−]\s*(\d+)(?=(?:번지)?(?:\s|[()]|$))(?!\s*[층호])/gu, "$1-$2");
  const match = pattern.exec(address);
  if (!match) return null;
  return {
    type,
    line: address.slice(0, match.index + match[0].length),
    locality: address.slice(0, match.index),
    numberLine: match[1].replace(/\s+/g, ""),
  };
}

export function parseKoreanAddress(value) {
  const road = parseRoadAddress(value);
  const parcel = parseJibunAddress(value);
  if (!road || (parcel && parcel.locality.length < road.locality.length)) return parcel;
  return road;
}

function normalizeRegionName(address) {
  return address
    .replace(REGION_NAME, (_, city, province) => city || province)
    .replace(/^세종시(?=\s|$)/u, "세종")
    .replace(/^\S+/u, (region) => PROVINCE_NAMES[region] ?? region)
    .replace(/특례시(?=\s|$)/u, "시");
}

function getBuildingAddress(value) {
  const parsed = parseKoreanAddress(value);
  if (!parsed) return cleanKoreanAddress(value).replace(/\s*,\s*/g, " ");
  if (parsed.type === "jibunAddress") return parsed.line;

  const locality = parsed.locality.replace(/(?:^|\s)[가-힣\d.]+(?:동|리|가)$/u, "");
  const streetAndNumber = parsed.line.slice(parsed.locality.length)
    .trim()
    .replace(/(로|길)\s+(\d+(?:번)?길)(?=\s|$)/u, "$1$2");
  return [locality, streetAndNumber].filter(Boolean).join(" ");
}

export function normalizePlaceAddress(value) {
  return normalizeRegionName(getBuildingAddress(value));
}

function withoutCityDistrict(address) {
  return address.replace(/(^|\s)([가-힣]+(?:특례)?시) [가-힣\d]+구(?=\s|$)/u, "$1$2");
}

export function isSamePlaceAddress(left, right) {
  const first = normalizePlaceAddress(left);
  const second = normalizePlaceAddress(right);
  if (!first || !second) return false;

  const compact = address => address.replace(/\s+/g, "");
  const firstKey = compact(first);
  const secondKey = compact(second);
  return firstKey === secondKey
    || firstKey === compact(withoutCityDistrict(second))
    || secondKey === compact(withoutCityDistrict(first));
}

export function getShortenedRoadKeywords(value) {
  const parsed = parseRoadAddress(value);
  if (!parsed) return [];
  const full = getBuildingAddress(value);
  if (!full) return [];
  const streetAndNumber = parsed.line
    .slice(parsed.locality.length)
    .trim()
    .replace(/(로|길)\s+(\d+(?:번)?길)(?=\s|$)/u, "$1$2");
  if (!streetAndNumber) return [];

  const keywords = new Set();
  const normalizedLocality = normalizeRegionName(
    parsed.locality.replace(/(?:^|\s)[가-힣\d.]+(?:동|리|가)$/u, ""),
  ).trim();
  const localityTokens = normalizedLocality ? normalizedLocality.split(/\s+/) : [];
  if (localityTokens.length >= 2) {
    const withoutProvince = localityTokens.slice(1).join(" ");
    keywords.add(`${withoutProvince} ${streetAndNumber}`);
    const compactWithoutDistrict = withoutCityDistrict(withoutProvince);
    if (compactWithoutDistrict !== withoutProvince) {
      keywords.add(`${compactWithoutDistrict} ${streetAndNumber}`);
    }
  }
  keywords.add(streetAndNumber);
  for (const keyword of [...keywords]) {
    keywords.add(keyword.replace(/(로|길)(\d+(?:번)?길)(?=\s|$)/u, "$1 $2"));
  }
  return [...keywords];
}

export function getShortenedParcelKeywords(value) {
  const parsed = parseJibunAddress(value);
  if (!parsed) return [];
  const full = getBuildingAddress(value);
  if (!full) return [];
  const parcelAndNumber = parsed.line.slice(parsed.locality.length).trim();
  if (!parcelAndNumber) return [];

  const keywords = new Set();
  const normalizedLocality = normalizeRegionName(parsed.locality).trim();
  const localityTokens = normalizedLocality ? normalizedLocality.split(/\s+/) : [];
  if (localityTokens.length >= 2) {
    const withoutProvince = localityTokens.slice(1).join(" ");
    keywords.add(`${withoutProvince} ${parcelAndNumber}`);
    const compactWithoutDistrict = withoutCityDistrict(withoutProvince);
    if (compactWithoutDistrict !== withoutProvince) {
      keywords.add(`${compactWithoutDistrict} ${parcelAndNumber}`);
    }
  }
  keywords.add(parcelAndNumber);
  return [...keywords];
}

export function matchesRoadAddressQuery(queryAddress, candidateAddress) {
  if (isSamePlaceAddress(queryAddress, candidateAddress)) return true;
  const query = parseRoadAddress(queryAddress);
  const candidate = parseRoadAddress(candidateAddress);
  if (!query || !candidate || query.numberLine !== candidate.numberLine) return false;
  if (!query.locality) return true;
  const candidateLocality = normalizeRegionName(candidate.locality).split(/\s+/).filter(Boolean);
  const queryLocality = normalizeRegionName(query.locality).split(/\s+/).filter(Boolean);
  return queryLocality.every((part) => candidateLocality.includes(part));
}

export function matchesKoreanAddressQuery(queryAddress, candidateAddress) {
  if (isSamePlaceAddress(queryAddress, candidateAddress)) return true;
  const query = parseKoreanAddress(queryAddress);
  if (!query) return false;
  if (query.type === "roadAddress") {
    return matchesRoadAddressQuery(queryAddress, candidateAddress);
  }
  const candidate = parseJibunAddress(candidateAddress);
  if (!candidate || query.numberLine !== candidate.numberLine) return false;
  if (!query.locality) return true;
  const candidateLocality = normalizeRegionName(candidate.locality).split(/\s+/).filter(Boolean);
  const queryLocality = normalizeRegionName(query.locality).split(/\s+/).filter(Boolean);
  return queryLocality.every((part) => candidateLocality.includes(part));
}

export function getPinSearchKeywordGroups({ roadAddress, address, jibunAddress } = {}) {
  const primary = new Set();
  const primaryAddress = roadAddress || address;
  let hasJibun = false;
  for (const [index, value] of [primaryAddress, jibunAddress].entries()) {
    const full = getBuildingAddress(value);
    if (!full) continue;
    if (index === 1) hasJibun = true;
    const normalized = normalizeRegionName(full);
    const variants = [normalized, full, withoutCityDistrict(normalized), withoutCityDistrict(full)];
    for (const variant of variants) primary.add(variant);
  }
  // Some place records keep a space before the branch road name.
  for (const keyword of [...primary]) {
    primary.add(keyword.replace(/(로|길)(\d+(?:번)?길)(?=\s|$)/u, "$1 $2"));
  }
  const fallback = [];
  const shortCandidates = [
    ...getShortenedRoadKeywords(primaryAddress),
    ...getShortenedParcelKeywords(jibunAddress || primaryAddress),
  ];
  for (const shortKeyword of shortCandidates) {
    if (!primary.has(shortKeyword) && !fallback.includes(shortKeyword)) {
      fallback.push(shortKeyword);
    }
  }
  return {
    primary: [...primary],
    fallback,
    hasJibun,
  };
}

export function getPinSearchKeywords(geocoded) {
  const { primary, fallback } = getPinSearchKeywordGroups(geocoded);
  return [...primary, ...fallback];
}

export function geocodedAddressResult(query, { roadAddress, jibunAddress, x, y }) {
  const candidate = query.type === "roadAddress" ? parseRoadAddress(roadAddress) : parseJibunAddress(jibunAddress);
  if (!candidate || query.numberLine !== candidate.numberLine) return null;

  const locality = normalizeRegionName(candidate.locality).split(/\s+/);
  if (query.locality && !isSamePlaceAddress(query.line, candidate.line)
    && !normalizeRegionName(query.locality).split(/\s+/).every(part => locality.includes(part))) {
    return null;
  }

  if (x == null || y == null || String(x).trim() === "" || String(y).trim() === "") return null;
  const longitude = Number(x), latitude = Number(y);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) ||
      longitude < 124 || longitude > 132 || latitude < 33 || latitude > 39) return null;
  return { name: candidate.line, address: candidate.line, [query.type]: candidate.line, x: longitude, y: latitude };
}

export function getNativeAddress(result) {
  const { region, subregion, city, district, street, streetNumber, name, formattedAddress } = result;
  const area = [region, subregion, city];
  const roadArea = /(?:동|리|가)$/u.test(district ?? "") ? area : [...area, district];
  const join = parts => [...new Set(parts.filter(Boolean))].join(" ");
  const roadCandidates = [
    formattedAddress,
    join([...roadArea, street, streetNumber]),
    join([...roadArea, name]),
  ];
  const jibunCandidates = [formattedAddress, join([...area, district, name])];
  return {
    roadAddress: roadCandidates.map(parseRoadAddress).find(Boolean)?.line ?? "",
    jibunAddress: jibunCandidates.map(parseJibunAddress).find(Boolean)?.line ?? "",
  };
}

export function throwIfGeocodingAborted(signal) {
  if (signal?.aborted) {
    const error = new Error("주소 조회가 취소되었습니다.");
    error.name = "AbortError";
    throw error;
  }
}
