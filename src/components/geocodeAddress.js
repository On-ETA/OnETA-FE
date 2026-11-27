import * as Location from "expo-location";
import { NativeModules, Platform } from "react-native";
import { ensureForegroundLocationPermission } from "./reverseGeocode";
import { geocodedAddressResult, getNativeAddress, parseKoreanAddress, throwIfGeocodingAborted } from "../utils/roadAddress";

export async function geocodeAddress({ keyword, signal } = {}) {
  throwIfGeocodingAborted(signal);
  const parsed = parseKoreanAddress(keyword);
  if (!parsed) return [];

  const isAndroid = Platform.OS === "android";
  const koreanGeocoder = isAndroid ? NativeModules?.OnetaGeocoder : null;
  if (isAndroid && !koreanGeocoder?.geocode) await ensureForegroundLocationPermission();
  throwIfGeocodingAborted(signal);
  const candidates = koreanGeocoder?.geocode
    ? await koreanGeocoder.geocode(parsed.line)
    : await Location.geocodeAsync(parsed.line);
  throwIfGeocodingAborted(signal);

  const results = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const { latitude, longitude } = candidate;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    const toResult = address => geocodedAddressResult(parsed, { ...getNativeAddress(address), x: longitude, y: latitude });
    let result = toResult(candidate);
    if (!result) {
      const addresses = koreanGeocoder?.geocode
        ? await koreanGeocoder.reverseGeocode(latitude, longitude)
        : await Location.reverseGeocodeAsync({ latitude, longitude });
      throwIfGeocodingAborted(signal);
      result = addresses.map(toResult).find(Boolean);
    }
    if (result && !seen.has(result.address)) {
      seen.add(result.address);
      results.push(result);
    }
  }
  return results;
}
