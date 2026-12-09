import React, { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { isRunningInExpoGo } from "expo";

import {
  NAVER_MAP_CLIENT_ID,
  NAVER_MAP_DEFAULT_CENTER,
} from "../config/naverMap";
import { colors, typography } from "../theme";

let naverMapsScriptPromise = null;
let naverMapIdSeed = 0;
let nativeNaverMapModule = null;
let naverMapPreconnected = false;
const NAVER_MAP_PRECONNECT_ORIGINS = [
  "https://oapi.map.naver.com",
  "https://nrbe.pstatic.net",
];
const LOCATION_DOT_COLOR = "#2563EB";
const LOCATION_DOT_SIZE = 18;

function ensureNaverMapPreconnect() {
  if (
    naverMapPreconnected ||
    typeof document === "undefined" ||
    typeof document.querySelector !== "function" ||
    !document.head?.appendChild
  ) {
    return;
  }

  naverMapPreconnected = true;

  for (const origin of NAVER_MAP_PRECONNECT_ORIGINS) {
    if (!document.querySelector(`link[rel="preconnect"][href="${origin}"]`)) {
      const preconnect = document.createElement("link");
      preconnect.rel = "preconnect";
      preconnect.href = origin;
      preconnect.crossOrigin = "anonymous";
      document.head.appendChild(preconnect);
    }

    if (!document.querySelector(`link[rel="dns-prefetch"][href="${origin}"]`)) {
      const dnsPrefetch = document.createElement("link");
      dnsPrefetch.rel = "dns-prefetch";
      dnsPrefetch.href = origin;
      document.head.appendChild(dnsPrefetch);
    }
  }
}

function getNativeNaverMapModule() {
  if (!nativeNaverMapModule) {
    nativeNaverMapModule = require("@mj-studio/react-native-naver-map");
  }
  return nativeNaverMapModule;
}

function loadNaverMapsScript(clientId) {
  if (typeof document === "undefined") {
    return Promise.reject(
      new Error("브라우저 환경에서만 웹 지도를 사용할 수 있습니다."),
    );
  }

  if (globalThis.naver?.maps) {
    return Promise.resolve(globalThis.naver.maps);
  }

  if (!naverMapsScriptPromise) {
    ensureNaverMapPreconnect();
    naverMapsScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");

      script.async = true;
      script.src =
        "https://oapi.map.naver.com/openapi/v3/maps.js" +
        `?ncpKeyId=${encodeURIComponent(clientId)}&submodules=geocoder`;

      script.onload = () => {
        if (globalThis.naver?.maps) {
          resolve(globalThis.naver.maps);
          return;
        }

        reject(
          new Error("네이버 지도 SDK를 초기화하지 못했습니다."),
        );
      };

      script.onerror = () => {
        reject(
          new Error("네이버 지도 SDK를 불러오지 못했습니다."),
        );
      };

      document.head.appendChild(script);
    }).catch((error) => {
      naverMapsScriptPromise = null;
      throw error;
    });
  }

  return naverMapsScriptPromise;
}

export function preloadNaverMap() {
  if (Platform.OS !== "web") {
    if (isRunningInExpoGo()) return Promise.resolve();
    try {
      getNativeNaverMapModule();
    } catch {
      // Ignore native module warmup errors in non-native/test runtimes.
    }
    return Promise.resolve();
  }
  return loadNaverMapsScript(NAVER_MAP_CLIENT_ID);
}

function normalizeMarkers(markers, fallbackMarker) {
  const normalizedMarkers = Array.isArray(markers)
    ? markers
        .map((marker) => ({
          latitude: Number(marker?.latitude),
          longitude: Number(marker?.longitude),
          label: typeof marker?.label === "string" ? marker.label : undefined,
          color: typeof marker?.color === "string" ? marker.color : undefined,
          highlighted: Boolean(marker?.highlighted),
        }))
        .filter(
          (marker) =>
            Number.isFinite(marker.latitude) &&
            Number.isFinite(marker.longitude),
        )
    : [];

  if (normalizedMarkers.length > 0) {
    return normalizedMarkers;
  }

  return fallbackMarker ? [fallbackMarker] : [];
}

function normalizePolylines(polylines) {
  if (!Array.isArray(polylines)) return [];
  return polylines
    .map((line, index) => {
      const coords = Array.isArray(line?.coords)
        ? line.coords
            .map((point) => ({
              latitude: Number(point?.latitude),
              longitude: Number(point?.longitude),
            }))
            .filter(
              (point) =>
                Number.isFinite(point.latitude) &&
                Number.isFinite(point.longitude),
            )
        : [];
      return {
        id: line?.id ?? `polyline-${index}`,
        coords,
        color: typeof line?.color === "string" ? line.color : "#14C871",
        width: Number.isFinite(Number(line?.width)) ? Number(line.width) : 5,
        dashed: Boolean(line?.dashed),
      };
    })
    .filter((line) => line.coords.length >= 2);
}

function hexToRgba(color, alpha) {
  if (typeof color === "string") {
    const trimmed = color.trim();
    const shortMatch = trimmed.match(/^#([0-9a-fA-F]{3})$/);
    if (shortMatch) {
      const [r, g, b] = shortMatch[1].split("").map((ch) => parseInt(ch + ch, 16));
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    const fullMatch = trimmed.match(/^#([0-9a-fA-F]{6})$/);
    if (fullMatch) {
      const hex = fullMatch[1];
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
  }
  return `rgba(20, 200, 113, ${alpha})`;
}

let webGlowStyleInjected = false;

function ensureWebMarkerGlowStyle() {
  if (
    webGlowStyleInjected ||
    typeof document === "undefined" ||
    !document.head?.appendChild
  ) {
    return;
  }
  if (typeof document.getElementById === "function" && document.getElementById("oneta-marker-glow-style")) {
    webGlowStyleInjected = true;
    return;
  }
  webGlowStyleInjected = true;
  const styleElement = document.createElement("style");
  styleElement.id = "oneta-marker-glow-style";
  styleElement.textContent =
    "@keyframes onetaMarkerGlowBlink {" +
    "0%, 100% { transform: translate(-50%, -68%) scale(1.18); opacity: 0.95; }" +
    "50% { transform: translate(-50%, -68%) scale(0.78); opacity: 0.12; }" +
    "}";
  document.head.appendChild(styleElement);
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createWebMarkers(maps, map, positions, onMarkerPress) {
  if (positions.some((position) => position.highlighted)) {
    ensureWebMarkerGlowStyle();
  }
  const entries = [];
  for (const position of positions) {
    const latLng = new maps.LatLng(position.latitude, position.longitude);
    const bgColor = position.color || "#14C871";

    if (position.highlighted) {
      const glowStrong = hexToRgba(bgColor, 0.72);
      const glowSoft = hexToRgba(bgColor, 0.34);
      const glowMarker = new maps.Marker({
        map,
        position: latLng,
        clickable: false,
        zIndex: 9,
        icon: {
          content:
            `<span aria-hidden="true" style="position:relative;display:block;width:54px;height:54px;border-radius:50%;` +
            `background:radial-gradient(circle, ${glowStrong} 0%, ${glowSoft} 55%, rgba(255,255,255,0) 75%);` +
            `box-shadow:0 0 18px ${glowStrong};animation:onetaMarkerGlowBlink 1.1s ease-in-out infinite;pointer-events:none;"></span>`,
          anchor: maps.Point ? new maps.Point(0, 0) : undefined,
        },
      });
      entries.push({ marker: glowMarker, listener: null });
    }

    const markerOptions = {
      map,
      position: latLng,
      ...(position.label ? { title: position.label } : {}),
      ...(position.highlighted ? { zIndex: 10 } : {}),
    };
    const marker = new maps.Marker(markerOptions);
    const listener = onMarkerPress
      ? maps.Event.addListener(marker, "click", () => onMarkerPress(position))
      : null;
    entries.push({ marker, listener });

    if (position.label) {
      const captionMarker = new maps.Marker({
        map,
        position: latLng,
        clickable: false,
        zIndex: position.highlighted ? 11 : 3,
        icon: {
          content:
            `<span style="display:inline-block;transform:translate(-50%,4px);white-space:nowrap;` +
            `font-family:SUIT,sans-serif;font-size:${position.highlighted ? 12 : 11}px;` +
            `font-weight:${position.highlighted ? 800 : 700};color:#191F28;` +
            `text-shadow:-1px -1px 0 #FFF,1px -1px 0 #FFF,-1px 1px 0 #FFF,1px 1px 0 #FFF,0 0 4px #FFF;` +
            `pointer-events:none;">${escapeHtml(position.label)}</span>`,
          anchor: maps.Point ? new maps.Point(0, 0) : undefined,
        },
      });
      entries.push({ marker: captionMarker, listener: null });
    }
  }
  return entries;
}

function removeWebMarkers(markers, maps) {
  for (const { marker, listener } of markers) {
    if (listener) maps?.Event?.removeListener(listener);
    marker.setMap?.(null);
  }
}

function createWebPolylines(maps, map, polylines) {
  if (typeof maps?.Polyline !== "function") return [];
  return polylines.map((line) => new maps.Polyline({
    map,
    path: line.coords.map((coord) => new maps.LatLng(coord.latitude, coord.longitude)),
    strokeColor: line.color,
    strokeWeight: line.width,
    strokeOpacity: 0.92,
    strokeLineCap: "round",
    strokeLineJoin: "round",
    strokeStyle: line.dashed ? "shortdash" : "solid",
  }));
}

function removeWebPolylines(polylines) {
  for (const polyline of polylines) {
    polyline?.setMap?.(null);
  }
}

function updateWebLocationMarker(markerRef, maps, map, currentLocation) {
  if (!currentLocation) {
    markerRef.current?.setMap(null);
    markerRef.current = null;
    return;
  }

  const { latitude, longitude } = currentLocation;
  const position = new maps.LatLng(latitude, longitude);
  if (markerRef.current) {
    markerRef.current.setPosition(position);
    return;
  }

  markerRef.current = new maps.Marker({
    map,
    position,
    clickable: false,
    icon: {
      content: `<span aria-hidden="true" style="display:block;box-sizing:border-box;width:${LOCATION_DOT_SIZE}px;height:${LOCATION_DOT_SIZE}px;border:2px solid white;border-radius:50%;background:${LOCATION_DOT_COLOR}"></span>`,
      anchor: new maps.Point(LOCATION_DOT_SIZE / 2, LOCATION_DOT_SIZE / 2),
    },
  });
}

function WebNaverMapView({
  center,
  clientId,
  currentLocation,
  level,
  markers,
  onCameraIdle,
  onMapPan,
  onMapPress,
  onMarkerPress,
  onReady,
  onError,
  polylines,
  showCenterMarker,
  style,
}) {
  const [errorMessage, setErrorMessage] = useState("");
  const mapsRef = useRef(null);
  const mapRef = useRef(null);
  const markerRefs = useRef([]);
  const polylineRefs = useRef([]);
  const locationMarkerRef = useRef(null);
  const onCameraIdleRef = useRef(onCameraIdle);
  const onMapPanRef = useRef(onMapPan);
  const onMapPressRef = useRef(onMapPress);
  const onMarkerPressRef = useRef(onMarkerPress);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  onReadyRef.current = onReady;
  onErrorRef.current = onError;
  onMapPanRef.current = onMapPan;
  onMarkerPressRef.current = onMarkerPress;

  useEffect(() => {
    onCameraIdleRef.current = onCameraIdle;
  }, [onCameraIdle]);

  useEffect(() => {
    onMapPressRef.current = onMapPress;
  }, [onMapPress]);

  const fallbackMarker = showCenterMarker ? center : null;
  const markerPositions = useMemo(() => normalizeMarkers(markers, fallbackMarker), [markers, fallbackMarker]);

  const markerKey = useMemo(
    () =>
      markerPositions
        .map(
          (marker) =>
            `${marker.latitude},${marker.longitude},${marker.label ?? ""},${marker.color ?? ""},${marker.highlighted ? 1 : 0}`,
        )
        .join("|"),
    [markerPositions],
  );
  const normalizedPolylines = useMemo(() => normalizePolylines(polylines), [polylines]);
  const polylineKey = useMemo(
    () =>
      normalizedPolylines
        .map((line) => `${line.id}:${line.color}:${line.width}:${line.dashed ? 1 : 0}:${line.coords.map((c) => `${c.latitude},${c.longitude}`).join(";")}`)
        .join("|"),
    [normalizedPolylines],
  );

  // Location can resolve while the SDK is loading. Initialize with the latest props.
  const initialMapStateRef = useRef(null);
  initialMapStateRef.current = { center, level, markerPositions, normalizedPolylines, currentLocation };

  const mapId = useMemo(() => {
    naverMapIdSeed += 1;

    return `naver-map-${naverMapIdSeed}`;
  }, []);

  useEffect(() => {
    let isActive = true;
    let clickListener = null;
    let dragListener = null;
    let idleListener = null;
    let readyListener = null;
    let resizeObserver = null;
    let hasNotifiedReady = false;

    setErrorMessage("");

    loadNaverMapsScript(clientId)
      .then((maps) => {
        if (!isActive) {
          return;
        }

        const mapElement =
          document.getElementById(mapId);

        if (!mapElement) {
          return;
        }

        mapElement.innerHTML = "";

        const initialState = initialMapStateRef.current;

        const map = new maps.Map(mapElement, {
          center: new maps.LatLng(
            initialState.center.latitude,
            initialState.center.longitude,
          ),
          zoom: initialState.level,
          scaleControl: false,
          logoControl: false,
          mapDataControl: false,
        });

        mapsRef.current = maps;
        mapRef.current = map;
        if (typeof ResizeObserver !== "undefined") {
          let wasZeroSized = false;
          resizeObserver = new ResizeObserver((entries) => {
            if (!isActive || !mapRef.current) return;
            const rect = entries?.[0]?.contentRect;
            if (rect && (rect.width === 0 || rect.height === 0)) {
              wasZeroSized = true;
              return;
            }
            maps.Event?.trigger?.(map, "resize");
            if (wasZeroSized) {
              wasZeroSized = false;
              const latestCenter = initialMapStateRef.current?.center;
              if (
                latestCenter &&
                Number.isFinite(latestCenter.latitude) &&
                Number.isFinite(latestCenter.longitude)
              ) {
                map.setCenter?.(
                  new maps.LatLng(latestCenter.latitude, latestCenter.longitude),
                );
              }
            }
          });
          resizeObserver.observe(mapElement);
        }
        dragListener = maps.Event.addListener(map, "dragstart", () => onMapPanRef.current?.());
        readyListener = maps.Event.addListener(map, "tilesloaded", () => {
          if (isActive && !hasNotifiedReady) {
            hasNotifiedReady = true;
            onReadyRef.current?.();
          }
        });
        updateWebLocationMarker(locationMarkerRef, maps, map, initialState.currentLocation);
        polylineRefs.current = createWebPolylines(maps, map, initialState.normalizedPolylines);
        markerRefs.current = createWebMarkers(
          maps, map, initialState.markerPositions, position => onMarkerPressRef.current?.(position),
        );

        idleListener = maps.Event.addListener(
          map,
          "idle",
          () => {
            const mapCenter = map.getCenter?.();

            const latitude = Number(
              typeof mapCenter?.lat === "function"
                ? mapCenter.lat()
                : mapCenter?.y,
            );

            const longitude = Number(
              typeof mapCenter?.lng === "function"
                ? mapCenter.lng()
                : mapCenter?.x,
            );

            if (
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude)
            ) {
              return;
            }

            onCameraIdleRef.current?.({
              latitude,
              longitude,
              zoom: map.getZoom?.(),
            });
          },
        );

        clickListener = maps.Event.addListener(
          map,
          "click",
          (event) => {
            const coord = event?.coord;

            if (!coord) {
              return;
            }

            const latitude = Number(
              typeof coord.lat === "function"
                ? coord.lat()
                : coord.y,
            );

            const longitude = Number(
              typeof coord.lng === "function"
                ? coord.lng()
                : coord.x,
            );

            if (
              !Number.isFinite(latitude) ||
              !Number.isFinite(longitude)
            ) {
              return;
            }

            onMapPressRef.current?.({
              latitude,
              longitude,
            });
          },
        );
      })
      .catch((error) => {
        if (!isActive) {
          return;
        }

        setErrorMessage(
          error?.message ??
            "네이버 지도를 불러오지 못했습니다.",
        );
        onErrorRef.current?.(error);
      });

    return () => {
      isActive = false;
      resizeObserver?.disconnect?.();
      resizeObserver = null;
      const maps = mapsRef.current;
      removeWebMarkers(markerRefs.current, maps);
      removeWebPolylines(polylineRefs.current);
      for (const listener of [readyListener, clickListener, idleListener, dragListener]) {
        if (listener) maps?.Event.removeListener(listener);
      }
      markerRefs.current = [];
      polylineRefs.current = [];
      updateWebLocationMarker(locationMarkerRef, null, null, null);
      try {
        mapRef.current?.destroy?.();
      } catch {
        // Ignore Naver Maps Web destroy errors during unmount.
      }
      mapRef.current = null;
      mapsRef.current = null;
    };
  }, [clientId, mapId]);

  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;

    if (!maps || !map) {
      return;
    }

    removeWebMarkers(markerRefs.current, maps);
    markerRefs.current = createWebMarkers(
      maps, map, markerPositions, position => onMarkerPressRef.current?.(position),
    );
  }, [markerKey]);

  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;

    if (!maps || !map) {
      return;
    }

    removeWebPolylines(polylineRefs.current);
    polylineRefs.current = createWebPolylines(maps, map, normalizedPolylines);
  }, [polylineKey]);

  useEffect(() => {
    if (mapsRef.current && mapRef.current) {
      updateWebLocationMarker(locationMarkerRef, mapsRef.current, mapRef.current, currentLocation);
    }
  }, [currentLocation]);

  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;

    if (!maps || !map) {
      return;
    }

    const currentCenter = map.getCenter?.();
    const currentLatitude = Number(
      typeof currentCenter?.lat === "function"
        ? currentCenter.lat()
        : currentCenter?.y,
    );
    const currentLongitude = Number(
      typeof currentCenter?.lng === "function"
        ? currentCenter.lng()
        : currentCenter?.x,
    );

    if (
      Number.isFinite(currentLatitude) &&
      Number.isFinite(currentLongitude) &&
      Math.abs(currentLatitude - center.latitude) < 0.0000001 &&
      Math.abs(currentLongitude - center.longitude) < 0.0000001
    ) {
      return;
    }

    map.setCenter?.(
      new maps.LatLng(
        center.latitude,
        center.longitude,
      ),
    );
  }, [center.latitude, center.longitude]);

  useEffect(() => {
    mapRef.current?.setZoom?.(level);
  }, [level]);

  return (
    <View style={[styles.container, style]}>
      <div
        id={mapId}
        style={styles.webMap}
      />

      {errorMessage ? (
        <View style={styles.errorOverlay}>
          <Text style={styles.fallbackTitle}>
            지도를 불러오지 못했습니다.
          </Text>

          <Text style={styles.fallbackText}>
            {errorMessage}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function NativeNaverMap({
  bearing,
  center,
  currentLocation,
  level,
  logoAlign = "BottomLeft",
  logoMargin,
  markers,
  onCameraIdle,
  onMapPan,
  onMapPress,
  onMarkerPress,
  onReady,
  polylines,
  showCenterMarker,
  style,
  tilt,
}) {
  const {
    NaverMapMarkerOverlay,
    NaverMapPolylineOverlay,
    NaverMapView: NativeNaverMapView,
  } = getNativeNaverMapModule();

  const fallbackMarker = showCenterMarker ? center : null;
  const markerPositions = useMemo(() => normalizeMarkers(markers, fallbackMarker), [markers, fallbackMarker]);
  const normalizedPolylines = useMemo(() => normalizePolylines(polylines), [polylines]);
  const hasHighlightedMarker = markerPositions.some((marker) => marker.highlighted);
  const [isGlowBright, setIsGlowBright] = useState(true);

  useEffect(() => {
    if (!hasHighlightedMarker || typeof setInterval !== "function") {
      setIsGlowBright(true);
      return undefined;
    }
    const timer = setInterval(() => {
      setIsGlowBright((previous) => !previous);
    }, 550);
    return () => {
      if (typeof clearInterval === "function") clearInterval(timer);
    };
  }, [hasHighlightedMarker]);

  const camera = useMemo(() => ({
    latitude: center.latitude,
    longitude: center.longitude,
    zoom: level,
    bearing,
    tilt,
  }), [center.latitude, center.longitude, level, bearing, tilt]);
  const observedCenterRef = useRef(center);

  const handleCameraChanged = ({ latitude, longitude, reason }) => {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const previous = observedCenterRef.current;
    observedCenterRef.current = { latitude, longitude };
    if (reason === "Gesture" && (Math.abs(latitude - previous.latitude) >= 0.0000001
      || Math.abs(longitude - previous.longitude) >= 0.0000001)) {
      onMapPan?.();
    }
  };

  const handleTapMap = (event) => {
    /*
     * @mj-studio/react-native-naver-map에서는
     * 일반적으로 latitude / longitude를 전달.
     *
     * 버전 차이를 고려해 coord도 fallback으로 처리.
     */
    const latitude = Number(
      event?.latitude ??
        event?.coord?.latitude ??
        event?.coord?.y,
    );

    const longitude = Number(
      event?.longitude ??
        event?.coord?.longitude ??
        event?.coord?.x,
    );

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      console.warn(
        "NaverMap onTapMap 좌표가 올바르지 않습니다.",
        event,
      );

      return;
    }

    onMapPress?.({
      latitude,
      longitude,
    });
  };

  const handleCameraIdle = (event) => {
    const latitude = Number(
      event?.latitude ??
        event?.coord?.latitude ??
        event?.coord?.y,
    );

    const longitude = Number(
      event?.longitude ??
        event?.coord?.longitude ??
        event?.coord?.x,
    );

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return;
    }

    observedCenterRef.current = { latitude, longitude };
    onCameraIdle?.({
      latitude,
      longitude,
      zoom: event?.zoom ?? event?.camera?.zoom,
      bearing: event?.bearing ?? event?.camera?.bearing,
      tilt: event?.tilt ?? event?.camera?.tilt,
    });
  };

  return (
    <NativeNaverMapView
      camera={camera}
      isExtentBoundedInKorea
      isIndoorEnabled={false}
      isNightModeEnabled={false}
      isShowCompass={false}
      isShowIndoorLevelPicker={false}
      isShowLocationButton={false}
      isShowScaleBar={false}
      isShowZoomControls={false}
      locale="ko"
      locationTrackingMode="None"
      logoAlign={logoAlign}
      logoMargin={logoMargin}
      style={[styles.container, style]}
      onCameraChanged={onMapPan ? handleCameraChanged : undefined}
      onCameraIdle={handleCameraIdle}
      onTapMap={handleTapMap}
      // Wait for the native SDK's first map load before showing the map as ready.
      onMapLoaded={onReady}
    >
      {NaverMapPolylineOverlay && normalizedPolylines.map((line) => (
        <NaverMapPolylineOverlay
          key={line.id}
          coords={line.coords}
          color={line.color}
          width={line.width}
          capType="Round"
          joinType="Round"
          zIndex={1}
        />
      ))}
      {currentLocation && (
        <NaverMapMarkerOverlay
          latitude={currentLocation.latitude}
          longitude={currentLocation.longitude}
          width={LOCATION_DOT_SIZE}
          height={LOCATION_DOT_SIZE}
          anchor={{ x: 0.5, y: 0.5 }}
          zIndex={3}
        >
          <View collapsable={false} style={styles.locationDot} />
        </NaverMapMarkerOverlay>
      )}
      {markerPositions.flatMap((marker, index) => {
        const bgColor = marker.color || colors.main;
        const caption = marker.label
          ? {
              text: marker.label,
              textSize: marker.highlighted ? 12 : 11,
              color: colors.gray09,
              haloColor: colors.white,
            }
          : undefined;

        const overlays = [];
        if (marker.highlighted) {
          overlays.push(
            <NaverMapMarkerOverlay
              key={`glow-${marker.latitude}-${marker.longitude}-${index}`}
              latitude={marker.latitude}
              longitude={marker.longitude}
              width={56}
              height={56}
              anchor={{ x: 0.5, y: 0.72 }}
              alpha={isGlowBright ? 0.95 : 0.15}
              zIndex={9}
            >
              <View
                collapsable={false}
                style={[
                  styles.defaultMarkerGlowOuter,
                  {
                    backgroundColor: hexToRgba(bgColor, 0.32),
                    borderColor: hexToRgba(bgColor, 0.7),
                  },
                ]}
              >
                <View
                  collapsable={false}
                  style={[
                    styles.defaultMarkerGlowInner,
                    { backgroundColor: hexToRgba(bgColor, 0.62) },
                  ]}
                />
              </View>
            </NaverMapMarkerOverlay>,
          );
        }

        overlays.push(
          <NaverMapMarkerOverlay
            key={`marker-${marker.latitude}-${marker.longitude}-${marker.label ?? ""}-${index}`}
            latitude={marker.latitude}
            longitude={marker.longitude}
            caption={caption}
            zIndex={marker.highlighted ? 10 : 2}
            onTap={onMarkerPress ? () => onMarkerPress(marker) : undefined}
          />,
        );

        return overlays;
      })}
    </NativeNaverMapView>
  );
}

const EXPO_GO_MAP_MESSAGE = "네이버 지도를 사용하려면 ON-ETA 개발 빌드를 실행해 주세요.";

function ExpoGoMapFallback({ onError, style }) {
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    onErrorRef.current?.(new Error(EXPO_GO_MAP_MESSAGE));
  }, []);

  return (
    <View style={[styles.container, style]}>
      <View style={styles.errorOverlay}>
        <Text style={styles.fallbackText}>{EXPO_GO_MAP_MESSAGE}</Text>
      </View>
    </View>
  );
}

export function NaverMapView({
  bearing,
  center,
  clientId = NAVER_MAP_CLIENT_ID,
  currentLocation,
  level = 15,
  logoAlign = "BottomLeft",
  logoMargin,
  markers,
  onCameraIdle,
  onMapPan,
  onMapPress,
  onMarkerPress,
  onReady,
  onError,
  polylines,
  showCenterMarker = true,
  style,
  tilt,
}) {
  const resolvedCenter =
    center ?? NAVER_MAP_DEFAULT_CENTER;

  if (Platform.OS === "web") {
    return (
      <WebNaverMapView
        center={resolvedCenter}
        clientId={clientId}
        currentLocation={currentLocation}
        level={level}
        markers={markers}
        onCameraIdle={onCameraIdle}
        onMapPan={onMapPan}
        onMapPress={onMapPress}
        onMarkerPress={onMarkerPress}
        onReady={onReady}
        onError={onError}
        polylines={polylines}
        showCenterMarker={showCenterMarker}
        style={style}
      />
    );
  }

  if (isRunningInExpoGo()) {
    return <ExpoGoMapFallback onError={onError} style={style} />;
  }

  return (
    <NativeNaverMap
      bearing={bearing}
      center={resolvedCenter}
      currentLocation={currentLocation}
      level={level}
      logoAlign={logoAlign}
      logoMargin={logoMargin}
      markers={markers}
      onCameraIdle={onCameraIdle}
      onMapPan={onMapPan}
      onMapPress={onMapPress}
      onMarkerPress={onMarkerPress}
      onReady={onReady}
      polylines={polylines}
      showCenterMarker={showCenterMarker}
      style={style}
      tilt={tilt}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },

  webMap: {
    width: "100%",
    height: "100%",
  },

  locationDot: {
    width: LOCATION_DOT_SIZE,
    height: LOCATION_DOT_SIZE,
    borderRadius: LOCATION_DOT_SIZE / 2,
    borderWidth: 2,
    borderColor: colors.white,
    backgroundColor: LOCATION_DOT_COLOR,
  },

  defaultMarkerGlowOuter: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },

  defaultMarkerGlowInner: {
    width: 30,
    height: 30,
    borderRadius: 15,
  },

  fallbackTitle: {
    ...typography.body01Sb,
    color: colors.gray09,
    textAlign: "center",
  },

  fallbackText: {
    marginTop: 8,
    ...typography.caption01M,
    color: colors.gray07,
    textAlign: "center",
  },

  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    backgroundColor: "rgba(255, 255, 255, 0.86)",
  },

});
