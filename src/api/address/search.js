import { getAccessToken } from "../auth/tokens";
import { reissueAuthTokens } from "../auth/reissue";
import { requestJson } from "../client";
import { geocodeAddress } from "../../components/geocodeAddress";
import {
  getPinSearchKeywords,
  matchesKoreanAddressQuery,
  matchesRoadAddressQuery,
  parseKoreanAddress,
  parseRoadAddress,
  throwIfGeocodingAborted,
} from "../../utils/roadAddress";

const ADDRESS_SEARCH_ENDPOINT = "/api/addresses/search";

function toQueryString(params = {}) {
  const query = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      query.append(key, value);
    }
  });

  const queryString = query.toString();

  return queryString ? `?${queryString}` : "";
}

function isAuthError(error) {
  return (
    error?.status === 401 ||
    error?.status === 403 ||
    error?.code === "C007" ||
    error?.code === "C005"
  );
}

function createBusinessError(response, fallbackMessage) {
  if (!response?.code || response.code === "SUCCESS") {
    return null;
  }

  const error = new Error(response.message ?? fallbackMessage);

  error.code = response.code;
  error.data = response;

  return error;
}

async function requestAddressSearchJson(options) {
  const fallbackMessage =
    options.errorMessage ?? "주소 검색에 실패했습니다.";

  try {
    const response = await requestJson(options);
    const businessError = createBusinessError(response, fallbackMessage);

    if (businessError) {
      throw businessError;
    }

    return response;
  } catch (error) {
    if (!isAuthError(error)) {
      throw error;
    }

    let refreshedToken;

    try {
      const reissued = await reissueAuthTokens({
        signal: options.signal,
      });
      refreshedToken = reissued.accessToken;
    } catch {
      throw error;
    }

    const response = await requestJson({
      ...options,
      accessToken: refreshedToken,
    });
    const businessError = createBusinessError(response, fallbackMessage);

    if (businessError) {
      throw businessError;
    }

    return response;
  }
}

function firstNonemptyText(...values) {
  return values.find(value => typeof value === "string" && value.trim())?.trim() ?? "";
}

function firstCoordinate(maximum, ...values) {
  for (const value of values) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) continue;
    const coordinate = Number(value);
    if (Number.isFinite(coordinate) && Math.abs(coordinate) <= maximum) return coordinate;
  }
  return undefined;
}

export function normalizeAddressSearchResult(result, index = 0) {
  const x = firstCoordinate(180, result?.x, result?.lng, result?.longitude, result?.lon);
  const y = firstCoordinate(90, result?.y, result?.lat, result?.latitude);
  const addressText = firstNonemptyText(result?.address, result?.roadAddress, result?.jibunAddress, result?.detail);
  const name = firstNonemptyText(result?.name, result?.placeName, result?.title) || addressText || "주소";

  return {
    id:
      result?.id ??
      result?.addressId ??
      result?.placeId ??
      `${name}-${addressText}-${index}`,
    name,
    address: addressText,
    roadAddress: addressText,
    x,
    y,
    raw: result,
  };
}

export async function searchAddresses({
  keyword,
  fallbackToGeocodedAddress = true,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  const trimmedKeyword = keyword?.trim?.() ?? "";

  if (!trimmedKeyword) {
    return [];
  }

  const response = await requestAddressSearchJson({
    path: `${ADDRESS_SEARCH_ENDPOINT}${toQueryString({
      keyword: trimmedKeyword,
    })}`,
    method: "GET",
    accessToken,
    signal,
    errorMessage: "주소 검색에 실패했습니다.",
  });
  const results = Array.isArray(response?.data) ? response.data : response;

  const normalizedResults = Array.isArray(results)
    ? results.map(normalizeAddressSearchResult)
    : [];
  if (!fallbackToGeocodedAddress) return normalizedResults;

  const parsedQuery = typeof parseKoreanAddress === "function"
    ? parseKoreanAddress(trimmedKeyword)
    : (typeof parseRoadAddress === "function" ? parseRoadAddress(trimmedKeyword) : null);

  if (normalizedResults.length > 1 || (normalizedResults.length > 0 && !parsedQuery)) {
    return normalizedResults;
  }

  // When a typed road/parcel address returns 0 or only 1 result, also query normalized/shortened
  // address variants in parallel and merge all places matching the requested address.
  const matchAddress = typeof matchesKoreanAddressQuery === "function"
    ? matchesKoreanAddressQuery
    : matchesRoadAddressQuery;
  if (parsedQuery && typeof getPinSearchKeywords === "function" && typeof matchAddress === "function") {
    const keywordPayload = parsedQuery.type === "jibunAddress"
      ? { jibunAddress: trimmedKeyword }
      : { roadAddress: trimmedKeyword };
    const alternateKeywords = getPinSearchKeywords(keywordPayload)
      .filter((candidate) => candidate && candidate !== trimmedKeyword);

    if (alternateKeywords.length > 0) {
      const merged = [...normalizedResults];
      const seenKeys = new Set(
        merged.map((item) => `${String(item?.name ?? "").trim()}|${String(item?.address ?? "").trim()}`),
      );
      const settled = await Promise.allSettled(
        alternateKeywords.map(async (altKeyword) => {
          throwIfGeocodingAborted(signal);
          const altResponse = await requestAddressSearchJson({
            path: `${ADDRESS_SEARCH_ENDPOINT}${toQueryString({ keyword: altKeyword })}`,
            method: "GET",
            accessToken,
            signal,
            errorMessage: "주소 검색에 실패했습니다.",
          });
          const altRaw = Array.isArray(altResponse?.data) ? altResponse.data : altResponse;
          return Array.isArray(altRaw) ? altRaw.map(normalizeAddressSearchResult) : [];
        }),
      );
      throwIfGeocodingAborted(signal);

      for (const entry of settled) {
        if (entry.status !== "fulfilled") continue;
        for (const item of entry.value) {
          const candidateAddresses = [
            item.raw?.roadAddress,
            item.raw?.road_address_name,
            item.roadAddress,
            item.address,
            item.raw?.address,
            item.raw?.address_name,
            item.raw?.jibunAddress,
          ].filter(Boolean);
          if (!candidateAddresses.some((addr) => matchAddress(trimmedKeyword, addr))) continue;
          const key = `${String(item?.name ?? "").trim()}|${String(item?.address ?? "").trim()}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            merged.push(item);
          }
        }
      }

      if (merged.length > 0) {
        return merged;
      }
    }
  }

  if (normalizedResults.length > 0) return normalizedResults;

  throwIfGeocodingAborted(signal);
  const addresses = await geocodeAddress({ keyword: trimmedKeyword, signal });
  throwIfGeocodingAborted(signal);
  return addresses.map(normalizeAddressSearchResult);
}
