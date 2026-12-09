import { useAddressSearch } from "../hooks/useAddressSearch";
import { useAndroidBackPress } from "../hooks/useAndroidBackPress";
import { ScreenTransition } from "../components/ScreenTransition";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Animated,
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Svg, { Circle, Line, Path } from "react-native-svg";

import ArrowLeftIcon from "../../assets/images/L.svg";
import MemoIcon from "../../public/images/memo.svg";
import PlusIcon from "../../public/images/plus.svg";
import { searchAddresses } from "../api/address/search";
import {
  createAddress,
  deleteAddress as deleteAddressRequest,
  getAddresses,
  normalizeAddress,
  setCurrentAddress,
  updateAddress as updateAddressRequest,
} from "../api/addresses";
import { Header, LocationToggleButton } from "../components";
import { NaverMapView, preloadNaverMap } from "../components/NaverMapView";
import { MapLoadingOverlay } from "../components/MapLoadingOverlay";
import { reverseGeocode, watchCurrentCoordinate } from "../components/reverseGeocode";
import { NAVER_MAP_DEFAULT_CENTER } from "../config/naverMap";
import { colors, singleLineInputStyle, typography } from "../theme";
import { getLocationErrorMessage } from "../utils/locationError";
import {
  flushCachedMapCenter,
  loadCachedMapCenter,
  readCachedMapCenter,
  rememberMapCenter,
} from "../utils/mapCenterCache";
import {
  normalizePlaceAddress,
  parseKoreanAddress,
} from "../utils/roadAddress";

const MAX_ADDRESS_COUNT = 5;
const LOCATION_CONSENT_KEY = "oneta.mapLocationConsent.v1";
const FALLBACK_MAP_CENTER = { latitude: 37.5563, longitude: 126.922 };

function getMapCoordinate(latitude, longitude) {
  const toNumber = (value) => (typeof value === "string" && value.trim() ? Number(value) : value);
  const y = toNumber(latitude);
  const x = toNumber(longitude);
  if (!Number.isFinite(y) || Math.abs(y) > 90 || !Number.isFinite(x) || Math.abs(x) > 180) {
    return null;
  }
  return { latitude: y, longitude: x };
}

function getPlaceCoordinate(place) {
  if (!place || typeof place !== "object") return null;
  return getMapCoordinate(
    place.y ?? place.latitude ?? place.lat,
    place.x ?? place.longitude ?? place.lng ?? place.lon,
  );
}

function isSameCoordinate(previous, coordinate) {
  return previous?.latitude === coordinate?.latitude && previous?.longitude === coordinate?.longitude;
}

function getSearchResultAddresses(result) {
  return [
    result?.raw?.roadAddress,
    result?.raw?.road_address_name,
    result?.roadAddress,
    result?.address,
    result?.raw?.address,
    result?.raw?.address_name,
    result?.raw?.detail,
    result?.jibunAddress,
    result?.raw?.jibunAddress,
  ].filter(Boolean);
}

function getSearchMarkerAddress(result) {
  if (!result || typeof parseKoreanAddress !== "function") return null;
  const addresses = getSearchResultAddresses(result).map(parseKoreanAddress).filter(Boolean);
  const roadAddress = addresses.find(({ type }) => type === "roadAddress")?.line ?? "";
  const jibunAddress = addresses.find(({ type }) => type === "jibunAddress")?.line ?? "";
  const address = roadAddress || jibunAddress;
  return address ? { address, roadAddress, jibunAddress, raw: result.raw } : null;
}

async function lookupPinAddress(coordinate) {
  let timer;
  try {
    return await Promise.race([
      reverseGeocode(coordinate),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("주소 조회 시간이 초과되었습니다.")), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function getAddressId(address) {
  const addressId = address?.addressId ?? address?.id;

  if (addressId === undefined || addressId === null || addressId === "") {
    return null;
  }

  return String(addressId);
}

function getAddressKey(address, index) {
  return getAddressId(address) ?? `${address?.name ?? "address"}-${address?.detail ?? address?.address ?? index}-${index}`;
}

function isAuthError(error) {
  return (
    error?.status === 401 ||
    error?.status === 403 ||
    error?.code === "C007" ||
    error?.code === "C005"
  );
}

function getCurrentAddressLabel(addresses) {
  const currentAddress = addresses.find((address) => address.isCurrent);
  const displayAddress = currentAddress ?? addresses[0];

  return displayAddress?.name ?? "";
}

export function AddressManagementScreen({
  backHandlingEnabled = true,
  onAuthRequired,
  onBackPress,
  onCurrentAddressChange,
  onAddressSelect,
}) {
  const [screenMode, setScreenModeState] = useState("list");
  const [transitionDirection, setTransitionDirection] = useState("forward");
  const setScreenMode = (mode, direction = "forward") => {
    setTransitionDirection(direction);
    setScreenModeState(mode);
  };
  const [addresses, setAddresses] = useState([]);
  const [isLoadingAddresses, setIsLoadingAddresses] = useState(false);
  const [addressLoadError, setAddressLoadError] = useState("");
  const [selectedResult, setSelectedResult] = useState(null);
  const [editingAddress, setEditingAddress] = useState(null);
  const [searchPurpose, setSearchPurpose] = useState("create");
  const [isRegisteringAddress, setIsRegisteringAddress] = useState(false);
  const [isUpdatingAddress, setIsUpdatingAddress] = useState(false);
  const [isDeletingAddress, setIsDeletingAddress] = useState(false);
  const [settingCurrentAddressId, setSettingCurrentAddressId] = useState(null);
  const [hasOpenedSearchMap, setHasOpenedSearchMap] = useState(false);
  const [searchMapSessionKey, setSearchMapSessionKey] = useState(0);

  const openSearchMap = (purpose) => {
    preloadNaverMap?.()?.catch?.(() => null);
    loadCachedMapCenter?.()?.catch?.(() => null);
    setSearchPurpose(purpose);
    setHasOpenedSearchMap(true);
    setSearchMapSessionKey((value) => value + 1);
    setScreenMode("search");
  };

  useEffect(() => {
    preloadNaverMap?.()?.catch?.(() => null);
    loadCachedMapCenter?.()?.catch?.(() => null);
  }, []);

  useEffect(() => {
    let isActive = true;

    async function loadAddresses() {
      setIsLoadingAddresses(true);
      setAddressLoadError("");

      try {
        const nextAddresses = await getAddresses();

        if (isActive) {
          setAddresses(nextAddresses);
          onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));
        }
      } catch (error) {
        if (isActive) {
          setAddresses([]);
          if (isAuthError(error)) {
            setAddressLoadError("로그인이 필요합니다.");
            Alert.alert("로그인이 필요합니다", "다시 로그인해 주세요.", [
              {
                text: "확인",
                onPress: onAuthRequired,
              },
            ]);
          } else {
            setAddressLoadError("주소를 불러오지 못했습니다.");
          }
        }
      } finally {
        if (isActive) {
          setIsLoadingAddresses(false);
        }
      }
    }

    loadAddresses();

    return () => {
      isActive = false;
    };
  }, []);

  const handleBackPress = () => {
    if (screenMode === "detail") {
      setScreenMode("search", "backward");
      return;
    }

    if (screenMode === "search") {
      setScreenMode(searchPurpose === "edit" ? "edit" : "list", "backward");
      return;
    }

    if (screenMode === "edit") {
      setScreenMode("list", "backward");
      return;
    }

    onBackPress?.();
  };

  useAndroidBackPress(() => {
    handleBackPress();
    return true;
  }, backHandlingEnabled);

  const registerAddress = async (alias) => {
    if (
      isRegisteringAddress ||
      !selectedResult ||
      addresses.length >= MAX_ADDRESS_COUNT
    ) {
      setScreenMode("list");
      return;
    }

    setIsRegisteringAddress(true);

    try {
      await createAddress({
        payload: {
          name: alias || selectedResult.name,
          address: selectedResult.address ?? selectedResult.roadAddress,
          x: selectedResult.x,
          y: selectedResult.y,
        },
      });

      const nextAddresses = await getAddresses({ forceRefresh: true });

      setAddresses(nextAddresses);
      onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));
      setScreenMode("list");
    } catch (error) {
      Alert.alert("주소 등록 실패", error?.message ?? "주소 등록에 실패했습니다.");
    } finally {
      setIsRegisteringAddress(false);
    }
  };

  const updateAddress = async (alias) => {
    if (isUpdatingAddress) {
      return;
    }

    if (!editingAddress) {
      setScreenMode("list");
      return;
    }

    const addressId = getAddressId(editingAddress);
    const nextAddressText = editingAddress.address ?? editingAddress.detail;

    setIsUpdatingAddress(true);

    if (!addressId) {
      try {
        const nextAddresses = await getAddresses({ forceRefresh: true });

        setAddresses(nextAddresses);
        onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));
        setEditingAddress(null);
        setScreenMode("list");
      } finally {
        setIsUpdatingAddress(false);
      }
      return;
    }

    try {
      const response = await updateAddressRequest({
        addressId,
        payload: {
          name: alias || editingAddress.name || editingAddress.placeName,
          address: nextAddressText,
          x: editingAddress.x,
          y: editingAddress.y,
        },
      });
      const updatedAddress = response?.data
        ? normalizeAddress(response.data)
        : null;

      setAddresses((current) => {
        const nextAddresses = current.map((address) =>
          getAddressId(address) === addressId
            ? updatedAddress ?? {
                ...address,
                ...editingAddress,
                name: alias || address.name,
                detail: nextAddressText,
                address: nextAddressText,
              }
            : address,
        );

        onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));

        return nextAddresses;
      });
      setScreenMode("list");
    } catch (error) {
      Alert.alert("주소 수정 실패", error?.message ?? "주소 수정에 실패했습니다.");
    } finally {
      setIsUpdatingAddress(false);
    }
  };

  const deleteAddress = async () => {
    if (!editingAddress || isDeletingAddress) {
      setScreenMode("list");
      return;
    }

    const addressId = getAddressId(editingAddress);

    if (!addressId) {
      const nextAddresses = await getAddresses({ forceRefresh: true });

      setAddresses(nextAddresses);
      onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));
      setEditingAddress(null);
      setScreenMode("list");
      return;
    }

    const previousAddresses = addresses;
    const nextAddresses = addresses.filter(
      (item) => getAddressId(item) !== addressId,
    );
    const deletedCurrentAddress = editingAddress.isCurrent;
    const nextCurrentAddress = deletedCurrentAddress ? nextAddresses[0] : null;
    let resolvedAddresses = nextAddresses;

    setIsDeletingAddress(true);
    setAddresses(nextAddresses);
    onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));
    setEditingAddress(null);
    setScreenMode("list");

    try {
      await deleteAddressRequest({ addressId });

      if (nextCurrentAddress) {
        const nextCurrentAddressId = getAddressId(nextCurrentAddress);
        const response = await setCurrentAddress({
          addressId: nextCurrentAddressId,
        });
        const changedAddress = response?.data
          ? normalizeAddress(response.data)
          : null;

        resolvedAddresses = nextAddresses.map((item) => {
          const itemAddressId = getAddressId(item);
          const isSelectedAddress = itemAddressId === nextCurrentAddressId;

          return {
            ...item,
            ...(isSelectedAddress ? changedAddress ?? {} : {}),
            current: isSelectedAddress,
            isCurrent: isSelectedAddress,
          };
        });
      }

      setAddresses(resolvedAddresses);
      onCurrentAddressChange?.(getCurrentAddressLabel(resolvedAddresses));
    } catch (error) {
      setAddresses(previousAddresses);
      onCurrentAddressChange?.(getCurrentAddressLabel(previousAddresses));
      Alert.alert("주소 삭제 실패", error?.message ?? "주소 삭제에 실패했습니다.");
    } finally {
      setIsDeletingAddress(false);
    }
  };

  const handleCurrentAddressPress = async (address) => {
    const addressId = getAddressId(address);

    if (!addressId || address.isCurrent || settingCurrentAddressId !== null) {
      return;
    }

    setSettingCurrentAddressId(addressId);

    try {
      const response = await setCurrentAddress({ addressId });
      const changedAddress = response?.data
        ? normalizeAddress(response.data)
        : null;

      setAddresses((current) => {
        const nextAddresses = current.map((item) => {
          const itemAddressId = getAddressId(item);
          const isSelectedAddress = itemAddressId === addressId;

          if (!isSelectedAddress) {
            return {
              ...item,
              current: false,
              isCurrent: false,
            };
          }

          return {
            ...item,
            ...(changedAddress ?? {}),
            current: true,
            isCurrent: true,
          };
        });

        onCurrentAddressChange?.(getCurrentAddressLabel(nextAddresses));

        return nextAddresses;
      });
    } catch (error) {
      Alert.alert(
        "현재 주소 설정 실패",
        error?.message ?? "현재 주소 설정에 실패했습니다.",
      );
    } finally {
      setSettingCurrentAddressId(null);
    }
  };

  const searchInitialCoordinate = searchPurpose === "edit"
    ? getPlaceCoordinate(editingAddress)
    : getPlaceCoordinate(selectedResult);

  const handleSearchResultPress = (result) => {
    if (searchPurpose === "edit") {
      setEditingAddress((current) => ({
        ...current,
        name: current?.name ?? "",
        placeName: result.name,
        detail: result.address ?? result.roadAddress,
        address: result.address ?? result.roadAddress,
        x: result.x,
        y: result.y,
      }));
      setScreenMode("edit");
      return;
    }

    setSelectedResult(result);
    setScreenMode("detail");
  };

  const renderStep = () => {
  if (screenMode === "search") {
    return (
      <AddressSearchScreen
        initialCoordinate={searchInitialCoordinate}
        isVisible
        onBackPress={handleBackPress}
        onResultPress={handleSearchResultPress}
        resetSessionKey={searchMapSessionKey}
        title={searchPurpose === "edit" ? "주소 변경" : "주소 등록"}
      />
    );
  }

  if (screenMode === "detail") {
    return (
      <AddressFormScreen
        address={{
          name: selectedResult?.name,
          detail: selectedResult?.address ?? selectedResult?.roadAddress,
        }}
        buttonLabel="주소 등록"
        initialAlias=""
        isSubmitting={isRegisteringAddress}
        onBackPress={handleBackPress}
        onChangeAddress={() => {
          openSearchMap("create");
        }}
        onSubmit={registerAddress}
        title="주소 상세"
      />
    );
  }

  if (screenMode === "edit") {
    return (
      <AddressFormScreen
        address={{
          name: editingAddress?.placeName,
          detail: editingAddress?.detail,
        }}
        buttonLabel="저장"
        initialAlias={editingAddress?.name ?? ""}
        isDeleting={isDeletingAddress}
        isSubmitting={isUpdatingAddress}
        onBackPress={handleBackPress}
        onChangeAddress={() => {
          openSearchMap("edit");
        }}
        onDelete={deleteAddress}
        onSubmit={updateAddress}
        title="주소 편집"
      />
    );
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader onBackPress={handleBackPress} title="주소 관리" />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator
      >
        {isLoadingAddresses ? (
          <View style={styles.statusCard}>
            <Text style={styles.statusText}>주소를 불러오는 중입니다.</Text>
          </View>
        ) : null}
        {!isLoadingAddresses && addressLoadError ? (
          <View style={styles.statusCard}>
            <Text style={styles.statusText}>{addressLoadError}</Text>
          </View>
        ) : null}
        {addresses.map((address, index) => (
          <AddressCard
            address={address}
            isSettingCurrent={settingCurrentAddressId !== null}
            key={getAddressKey(address, index)}
            selectionOnly={Boolean(onAddressSelect)}
            onCurrentPress={() => onAddressSelect ? onAddressSelect(address) : handleCurrentAddressPress(address)}
            onEditPress={() => {
              setEditingAddress(address);
              setSearchPurpose("edit");
              setScreenMode("edit");
            }}
          />
        ))}
        {onAddressSelect && !isLoadingAddresses && !addressLoadError && addresses.length === 0 ? (
          <Text style={styles.statusText}>등록된 주소가 없습니다.</Text>
        ) : null}
        {!onAddressSelect && addresses.length < MAX_ADDRESS_COUNT ? (
          <Pressable
            accessibilityLabel="주소 추가"
            accessibilityRole="button"
            onPress={() => {
              setSelectedResult(null);
              openSearchMap("create");
            }}
            style={styles.addressAddCard}
          >
            <PlusIcon height={30} width={30} />
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
  };
  if (!hasOpenedSearchMap) {
    return (
      <ScreenTransition transitionKey={screenMode} direction={transitionDirection} animateOnMount={false}>
        {renderStep()}
      </ScreenTransition>
    );
  }

  return (
    <ScreenTransition transitionKey={screenMode} direction={transitionDirection} animateOnMount={false}>
      <View
        pointerEvents={screenMode === "search" ? "auto" : "none"}
        style={screenMode === "search" ? styles.searchMapLayer : styles.searchMapHidden}
      >
        <AddressSearchScreen
          initialCoordinate={searchInitialCoordinate}
          isVisible={screenMode === "search"}
          onBackPress={handleBackPress}
          onResultPress={handleSearchResultPress}
          resetSessionKey={searchMapSessionKey}
          title={searchPurpose === "edit" ? "주소 변경" : "주소 등록"}
        />
      </View>
      {screenMode !== "search" ? renderStep() : null}
    </ScreenTransition>
  );
}

function AddressSearchScreen({
  initialCoordinate = null,
  isVisible = true,
  onBackPress,
  onResultPress,
  resetSessionKey = 0,
  title = "주소 등록",
}) {
  const [keyword, setKeyword] = useState("");
  const [isSearchResultsHidden, setIsSearchResultsHidden] = useState(false);
  const { results, isSearching, error: searchError } = useAddressSearch({ keyword, enabled: isVisible });
  const trimmedKeyword = keyword.trim();
  const hasKeyword = trimmedKeyword.length > 0;
  const showSearchResultPanel = hasKeyword && !isSearchResultsHidden;
  const searchInputRef = useRef(null);

  const defaultCenter = NAVER_MAP_DEFAULT_CENTER ?? FALLBACK_MAP_CENTER;
  const initialCenterRef = useRef(initialCoordinate ?? defaultCenter);
  const [mapCamera, setMapCamera] = useState(() => {
    if (initialCoordinate) {
      return { center: initialCoordinate, zoom: 15, bearing: 0, tilt: 0 };
    }
    const cachedCenter = readCachedMapCenter?.();
    return {
      center: cachedCenter === null ? initialCenterRef.current : cachedCenter,
      zoom: 15,
      bearing: 0,
      tilt: 0,
    };
  });
  const isMapCenterReady = mapCamera.center !== undefined;

  const [isMapLoading, setIsMapLoading] = useState(true);
  const [userLocation, setUserLocation] = useState(null);
  const [locationMode, setLocationMode] = useState("off");
  const locationModeRef = useRef("off");
  const isLocationEnabled = locationMode !== "off";
  const isFollowingLocation = locationMode === "follow";
  const [isLocationConsentVisible, setIsLocationConsentVisible] = useState(false);
  const [currentLocationError, setCurrentLocationError] = useState(null);
  const [isCoarseLocation, setIsCoarseLocation] = useState(false);
  const hasLocationConsentRef = useRef(false);
  const locationConsentReadRef = useRef(null);
  const stopLocationWatchRef = useRef(null);

  const PIN_RESULT_ROW_HEIGHT = 68;
  const PIN_MAX_VISIBLE_ITEMS = 3;
  const PIN_LIST_MAX_HEIGHT = PIN_RESULT_ROW_HEIGHT * PIN_MAX_VISIBLE_ITEMS;
  const [mapSelectedCoordinate, setMapSelectedCoordinate] = useState(null);
  const [mapSelectedResults, setMapSelectedResults] = useState([]);
  const [selectedMapResultIndex, setSelectedMapResultIndex] = useState(0);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false);
  const [mapSelectionError, setMapSelectionError] = useState("");
  const mapSelectionScrollRef = useRef(null);
  const [mapSelectionScrollOffset, setMapSelectionScrollOffset] = useState(0);
  const [mapSelectionViewportHeight, setMapSelectionViewportHeight] = useState(PIN_LIST_MAX_HEIGHT);
  const [mapSelectionContentHeight, setMapSelectionContentHeight] = useState(0);
  const [mapSelectionSheetHeight, setMapSelectionSheetHeight] = useState(0);
  const selectionSheetTranslateY = useRef(
    Animated?.Value ? new Animated.Value(0) : null,
  ).current;
  const mapPressRequestIdRef = useRef(0);
  const pinSearchControllerRef = useRef(null);
  const lastResetSessionKeyRef = useRef(resetSessionKey);

  const expandSelectionSheet = (animateFromBottom = false) => {
    if (!selectionSheetTranslateY) return;
    if (animateFromBottom) {
      selectionSheetTranslateY?.setValue?.(260);
      if (typeof Animated?.spring === "function") {
        Animated.spring(selectionSheetTranslateY, {
          toValue: 0,
          useNativeDriver: false,
        })?.start?.();
        return;
      }
    }
    selectionSheetTranslateY?.setValue?.(0);
  };

  useEffect(() => () => {
    locationConsentReadRef.current = null;
    mapPressRequestIdRef.current += 1;
    pinSearchControllerRef.current?.abort();
    flushCachedMapCenter?.();
  }, []);

  useEffect(() => {
    if (lastResetSessionKeyRef.current === resetSessionKey) return;
    lastResetSessionKeyRef.current = resetSessionKey;
    pinSearchControllerRef.current?.abort();
    mapPressRequestIdRef.current += 1;
    searchInputRef.current?.blur?.();
    setKeyword("");
    setIsSearchResultsHidden(false);
    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setIsReverseGeocoding(false);
    setMapSelectionScrollOffset(0);
    setMapSelectionContentHeight(0);
    locationModeRef.current = "off";
    setLocationMode("off");
    stopLocationWatchRef.current?.();
    stopLocationWatchRef.current = null;
    setUserLocation(null);
    setCurrentLocationError(null);
    setIsCoarseLocation(false);
    setIsLocationConsentVisible(false);
    if (initialCoordinate) {
      setMapCamera((previous) => ({
        ...previous,
        center: initialCoordinate,
        zoom: 15,
      }));
    }
  }, [resetSessionKey, initialCoordinate]);

  useEffect(() => {
    if (isMapCenterReady) return undefined;
    if (typeof loadCachedMapCenter !== "function") {
      setMapCamera((previous) => (previous.center ? previous : { ...previous, center: initialCenterRef.current }));
      return undefined;
    }

    let isActive = true;
    loadCachedMapCenter().then((center) => {
      if (!isActive) return;
      setMapCamera((previous) => (previous.center ? previous : {
        ...previous,
        center: center ?? initialCenterRef.current,
      }));
    });
    return () => { isActive = false; };
  }, [isMapCenterReady]);

  useEffect(() => {
    if (mapCamera.center) rememberMapCenter?.(mapCamera.center);
  }, [mapCamera.center]);

  useEffect(() => {
    if (typeof watchCurrentCoordinate !== "function") return undefined;

    function stopWatch() {
      stopLocationWatchRef.current?.();
      stopLocationWatchRef.current = null;
    }

    function startWatch() {
      if (!isVisible || stopLocationWatchRef.current || locationModeRef.current === "off") return;

      stopLocationWatchRef.current = watchCurrentCoordinate((coordinate) => {
        if (locationModeRef.current === "off") return;
        setUserLocation((previous) => (isSameCoordinate(previous, coordinate) ? previous : coordinate));
        if (locationModeRef.current === "follow") {
          setMapCamera((previous) => (isSameCoordinate(previous.center, coordinate)
            ? previous
            : { ...previous, center: coordinate }));
        }
      }, (error) => {
        if (locationModeRef.current === "off") return;
        locationModeRef.current = "off";
        setLocationMode("off");
        setUserLocation(null);
        setIsCoarseLocation(false);
        setCurrentLocationError(error);
      }, {
        onAccuracyStatus: (status) => {
          if (locationModeRef.current !== "off") setIsCoarseLocation(status === "coarse");
        },
      });
    }

    if (!isVisible) {
      stopWatch();
      flushCachedMapCenter?.();
      return undefined;
    }

    const listener = AppState?.addEventListener?.("change", (state) => {
      if (state === "background") {
        stopWatch();
        setUserLocation(null);
        flushCachedMapCenter?.();
      } else if (state === "active") {
        startWatch();
      }
    });
    if (isLocationEnabled && AppState?.currentState !== "background") startWatch();

    return () => {
      listener?.remove?.();
      stopWatch();
    };
  }, [isLocationEnabled, isVisible]);

  const searchResultMarkers = useMemo(
    () => (Array.isArray(results) ? results.map(getPlaceCoordinate).filter(Boolean) : []),
    [results],
  );

  useEffect(() => {
    if (!hasKeyword || locationModeRef.current === "follow") return;
    const firstMarker = searchResultMarkers[0];
    if (firstMarker) {
      setMapCamera((previous) => (isSameCoordinate(previous.center, firstMarker)
        ? previous
        : { ...previous, center: firstMarker }));
    }
  }, [hasKeyword, searchResultMarkers]);

  const followLocation = () => {
    locationModeRef.current = "follow";
    setLocationMode("follow");
    setCurrentLocationError(null);
  };

  const pauseLocationFollow = () => {
    if (locationModeRef.current !== "follow") return;
    locationModeRef.current = "display";
    setLocationMode("display");
  };

  const handleMapPan = () => {
    pauseLocationFollow();
    if (hasKeyword && !isSearchResultsHidden) {
      setIsSearchResultsHidden(true);
      searchInputRef.current?.blur?.();
    }
  };

  const handleSearchInputFocus = () => {
    if (isSearchResultsHidden) {
      setIsSearchResultsHidden(false);
    }
  };

  const toggleLocation = async () => {
    if (locationModeRef.current !== "off") {
      locationModeRef.current = "off";
      setLocationMode("off");
      stopLocationWatchRef.current?.();
      stopLocationWatchRef.current = null;
      setUserLocation(null);
      setIsCoarseLocation(false);
      return;
    }
    if (hasLocationConsentRef.current) {
      followLocation();
      return;
    }
    if (locationConsentReadRef.current) return;

    const request = AsyncStorage?.getItem?.(LOCATION_CONSENT_KEY)?.catch?.(() => null) ?? Promise.resolve(null);
    locationConsentReadRef.current = request;
    const consent = await request;
    if (locationConsentReadRef.current !== request) return;
    locationConsentReadRef.current = null;

    if (consent === "accepted") {
      hasLocationConsentRef.current = true;
      followLocation();
    } else {
      setIsLocationConsentVisible(true);
    }
  };

  const acceptLocationConsent = () => {
    hasLocationConsentRef.current = true;
    AsyncStorage?.setItem?.(LOCATION_CONSENT_KEY, "accepted")?.catch?.(() => null);
    setIsLocationConsentVisible(false);
    followLocation();
  };

  const handleKeywordChange = (value) => {
    pinSearchControllerRef.current?.abort();
    mapPressRequestIdRef.current += 1;
    if (value.trim()) pauseLocationFollow();
    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setIsReverseGeocoding(false);
    setIsSearchResultsHidden(false);
    setKeyword(value);
    if (value.trim()) {
      setMapCamera((previous) => (previous.zoom === 13 ? previous : { ...previous, zoom: 13 }));
    }
  };

  const handleMapCameraIdle = ({ latitude, longitude, zoom, bearing, tilt }) => {
    const center = getMapCoordinate(latitude, longitude);
    if (!center) return;
    const following = locationModeRef.current === "follow";

    setMapCamera((previous) => {
      const nextCenter = following ? previous.center : center;
      const nextZoom = Number.isFinite(zoom) ? zoom : previous.zoom;
      const nextBearing = Number.isFinite(bearing) ? bearing : previous.bearing;
      const nextTilt = Number.isFinite(tilt) ? tilt : previous.tilt;
      const sameCenter = previous.center && nextCenter
        && Math.abs(previous.center.latitude - nextCenter.latitude) < 0.0000001
        && Math.abs(previous.center.longitude - nextCenter.longitude) < 0.0000001;
      if (sameCenter && nextZoom === previous.zoom && nextBearing === previous.bearing && nextTilt === previous.tilt) {
        return previous;
      }
      return {
        center: sameCenter ? previous.center : nextCenter,
        zoom: nextZoom,
        bearing: nextBearing,
        tilt: nextTilt,
      };
    });
  };

  const handleMapPress = async ({ latitude, longitude }, markerResult) => {
    const coordinate = getMapCoordinate(latitude, longitude);
    if (!coordinate) return;
    const { latitude: resolvedLatitude, longitude: resolvedLongitude } = coordinate;

    pinSearchControllerRef.current?.abort();
    const pinController = new AbortController();
    pinSearchControllerRef.current = pinController;
    pauseLocationFollow();

    const requestId = mapPressRequestIdRef.current + 1;
    mapPressRequestIdRef.current = requestId;

    setMapSelectedCoordinate(coordinate);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setMapSelectionScrollOffset(0);
    setMapSelectionContentHeight(0);
    mapSelectionScrollRef.current?.scrollTo?.({ y: 0, animated: false });
    setKeyword("");
    setIsSearchResultsHidden(false);
    setIsReverseGeocoding(true);
    searchInputRef.current?.blur?.();

    try {
      const geocoded = getSearchMarkerAddress(markerResult) ?? await lookupPinAddress(coordinate);
      if (pinController.signal.aborted || requestId !== mapPressRequestIdRef.current) return;

      const rawPinAddress = geocoded?.roadAddress || geocoded?.address || geocoded?.jibunAddress || "";
      const pinAddress = typeof normalizePlaceAddress === "function"
        ? normalizePlaceAddress(rawPinAddress)
        : rawPinAddress.trim();

      if (!pinAddress) {
        throw new Error("선택한 위치의 주소 정보가 없습니다.");
      }

      let searchResults = [];
      let searchErrorMessage = "";

      if (typeof searchAddresses === "function") {
        try {
          const found = await searchAddresses({
            keyword: pinAddress,
            fallbackToGeocodedAddress: false,
            signal: pinController.signal,
          });
          if (pinController.signal.aborted) return;
          searchResults = Array.isArray(found) ? found : [];
        } catch (error) {
          searchErrorMessage = error?.message || "업체 목록을 불러오지 못했습니다.";
        }
      }

      if (pinController.signal.aborted || requestId !== mapPressRequestIdRef.current) return;

      const baseResults = markerResult
        ? [
            markerResult,
            ...searchResults.filter(
              (item) =>
                item?.id !== markerResult?.id &&
                !(item?.name && item.name === markerResult?.name && (item?.address || item?.roadAddress) === (markerResult?.address || markerResult?.roadAddress)),
            ),
          ]
        : searchResults;

      const normalizedResults = baseResults.map((result, index) => {
        const resolvedAddress = result?.address || result?.roadAddress || pinAddress;
        const resolvedName = result?.name || resolvedAddress || pinAddress;
        return {
          ...result,
          id: result?.id ?? `map-${resolvedLatitude}-${resolvedLongitude}-${index}`,
          name: resolvedName,
          address: resolvedAddress,
          roadAddress: result?.roadAddress || resolvedAddress,
          x: Number.isFinite(Number(result?.x)) ? Number(result.x) : resolvedLongitude,
          y: Number.isFinite(Number(result?.y)) ? Number(result.y) : resolvedLatitude,
        };
      });

      const fallbackResult = {
        id: `map-${resolvedLatitude}-${resolvedLongitude}`,
        name: pinAddress,
        address: pinAddress,
        roadAddress: geocoded.roadAddress ? pinAddress : "",
        x: resolvedLongitude,
        y: resolvedLatitude,
        latitude: resolvedLatitude,
        longitude: resolvedLongitude,
        raw: geocoded.raw,
      };

      setMapSelectedResults(normalizedResults.length > 0 ? normalizedResults : [fallbackResult]);
      setMapSelectionError(normalizedResults.length === 0 ? searchErrorMessage : "");
      expandSelectionSheet(true);
    } catch {
      if (pinController.signal.aborted || requestId !== mapPressRequestIdRef.current) return;

      setMapSelectedResults([{
        id: `map-${resolvedLatitude}-${resolvedLongitude}`,
        name: markerResult?.name || "선택한 위치",
        address: `${resolvedLatitude.toFixed(6)}, ${resolvedLongitude.toFixed(6)}`,
        roadAddress: "",
        x: resolvedLongitude,
        y: resolvedLatitude,
        latitude: resolvedLatitude,
        longitude: resolvedLongitude,
        raw: markerResult?.raw ?? coordinate,
      }]);
      setMapSelectionError("선택한 위치의 주소를 확인하지 못했습니다.");
      expandSelectionSheet(true);
    } finally {
      if (requestId === mapPressRequestIdRef.current) {
        setIsReverseGeocoding(false);
      }
    }
  };

  const handleSearchMarkerPress = (coordinate) => {
    const matched = (Array.isArray(results) ? results : []).find((result) => {
      const position = getPlaceCoordinate(result);
      return position?.latitude === coordinate.latitude && position?.longitude === coordinate.longitude;
    });
    if (matched) handleMapPress(coordinate, matched);
  };

  const applyMapSelectedPlace = () => {
    const selected = mapSelectedResults[selectedMapResultIndex] ?? mapSelectedResults[0];
    if (!selected || !mapSelectedCoordinate) return;

    onResultPress?.({
      ...selected,
      name: selected.name || selected.address || selected.roadAddress || "선택한 위치",
      address: selected.address || selected.roadAddress || selected.name || "",
      roadAddress: selected.roadAddress || selected.address || "",
      x: Number.isFinite(Number(mapSelectedCoordinate.longitude))
        ? Number(mapSelectedCoordinate.longitude)
        : selected.x,
      y: Number.isFinite(Number(mapSelectedCoordinate.latitude))
        ? Number(mapSelectedCoordinate.latitude)
        : selected.y,
    });
  };

  const hasMapSelection = Boolean(mapSelectedCoordinate);
  const showMapSelectionSheet = hasMapSelection && !isReverseGeocoding && mapSelectedResults.length > 0;
  const canApplyMapSelection = showMapSelectionSheet;
  const visiblePinItemCount = Math.min(Math.max(mapSelectedResults.length, 1), PIN_MAX_VISIBLE_ITEMS);
  const pinListViewportHeight = visiblePinItemCount * PIN_RESULT_ROW_HEIGHT;
  const isPinListScrollable = mapSelectedResults.length > PIN_MAX_VISIBLE_ITEMS;
  const effectivePinViewportHeight = Math.min(
    mapSelectionViewportHeight || pinListViewportHeight,
    pinListViewportHeight,
  );
  const effectivePinContentHeight = Math.max(
    mapSelectionContentHeight,
    mapSelectedResults.length * PIN_RESULT_ROW_HEIGHT,
    effectivePinViewportHeight,
  );
  const pinScrollbarTrackHeight = Math.max(effectivePinViewportHeight - 12, 24);
  const pinScrollbarThumbHeight = Math.max(
    24,
    Math.round(pinScrollbarTrackHeight * (effectivePinViewportHeight / effectivePinContentHeight)),
  );
  const pinScrollbarMaxTravel = Math.max(pinScrollbarTrackHeight - pinScrollbarThumbHeight, 0);
  const pinScrollableRange = Math.max(effectivePinContentHeight - effectivePinViewportHeight, 1);
  const pinScrollbarThumbTop = Math.round(
    pinScrollbarMaxTravel * Math.min(1, Math.max(0, mapSelectionScrollOffset / pinScrollableRange)),
  );
  const SelectionSheetContainer = selectionSheetTranslateY && Animated?.View ? Animated.View : View;
  const mapMarkers = useMemo(() => {
    if (mapSelectedCoordinate) return [mapSelectedCoordinate];
    return hasKeyword ? searchResultMarkers : undefined;
  }, [mapSelectedCoordinate, hasKeyword, searchResultMarkers]);
  const estimatedPinSheetHeight = 100 + pinListViewportHeight + (mapSelectionError ? 44 : 0);
  const logoBottomMargin = showMapSelectionSheet
    ? Math.max(mapSelectionSheetHeight, estimatedPinSheetHeight) + 8
    : (!hasMapSelection ? 68 : 12);
  const mapLogoMargin = useMemo(
    () => ({ left: 12, bottom: logoBottomMargin }),
    [logoBottomMargin],
  );

  return (
    <View style={styles.mapScreen}>
      <View style={styles.mapCanvas}>
        {NaverMapView && isMapCenterReady ? (
          <NaverMapView
            bearing={mapCamera.bearing}
            center={mapCamera.center}
            currentLocation={isLocationEnabled ? userLocation : null}
            level={mapCamera.zoom}
            logoAlign="BottomLeft"
            logoMargin={mapLogoMargin}
            markers={mapMarkers}
            onCameraIdle={handleMapCameraIdle}
            onError={() => setIsMapLoading(false)}
            onMapPan={isFollowingLocation || showSearchResultPanel ? handleMapPan : undefined}
            onMapPress={handleMapPress}
            onMarkerPress={hasKeyword && !hasMapSelection ? handleSearchMarkerPress : undefined}
            onReady={() => setIsMapLoading(false)}
            showCenterMarker={false}
            tilt={mapCamera.tilt}
          />
        ) : null}
      </View>

      <View style={styles.mapHeaderLayer}>
        <ScreenHeader onBackPress={onBackPress} title={title} />
        <View style={styles.mapSearchRow}>
          <View style={styles.mapSearchInputWrap}>
            <SearchIcon />
            <TextInput
              onChangeText={handleKeywordChange}
              onFocus={handleSearchInputFocus}
              onPressIn={handleSearchInputFocus}
              placeholder="주소, 장소명 또는 건물명으로 검색"
              placeholderTextColor={colors.gray06}
              ref={searchInputRef}
              style={styles.mapSearchInput}
              underlineColorAndroid="transparent"
              value={keyword}
            />
            {hasKeyword ? (
              <Pressable
                accessibilityLabel="검색어 지우기"
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => handleKeywordChange("")}
                style={styles.clearButton}
              >
                <CloseIcon />
              </Pressable>
            ) : null}
          </View>
          {LocationToggleButton ? (
            <LocationToggleButton
              enabled={isLocationEnabled}
              following={isFollowingLocation}
              onPress={toggleLocation}
            />
          ) : null}
        </View>

        {(currentLocationError || (isLocationEnabled && (!userLocation || isCoarseLocation))) ? (
          <Text accessibilityLiveRegion="polite" style={styles.currentLocationStatus}>
            {currentLocationError
              ? (getLocationErrorMessage?.(currentLocationError) ?? "현재 위치를 확인할 수 없습니다.")
              : !userLocation
                ? "현재 위치를 불러오는 중"
                : "대략적인 위치만 허용되어 오차가 클 수 있습니다. 기기 설정에서 정확한 위치를 켜주세요."}
          </Text>
        ) : null}

        {showSearchResultPanel ? (
          <View style={styles.mapResultPanel}>
            {isSearching ? (
              <Text style={styles.mapResultStatus}>주소를 검색하는 중입니다.</Text>
            ) : searchError ? (
              <Text style={styles.mapResultStatus}>{searchError}</Text>
            ) : results.length === 0 ? (
              <Text style={styles.mapResultStatus}>검색 결과가 없습니다.</Text>
            ) : (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                style={styles.mapResultList}
              >
                {results.map((result, index) => {
                  const address = result.roadAddress || result.address;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      key={`${result.id ?? result.name}-${index}`}
                      onPress={() => onResultPress?.(result)}
                      style={styles.mapResultRow}
                    >
                      <Text numberOfLines={1} style={styles.mapResultName}>{result.name}</Text>
                      {address && result.name !== address ? (
                        <Text numberOfLines={1} style={styles.mapResultAddress}>{address}</Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        ) : null}
      </View>

      {showMapSelectionSheet ? (
        <SelectionSheetContainer
          onLayout={(event) => {
            const nextHeight = event?.nativeEvent?.layout?.height;
            if (Number.isFinite(nextHeight) && nextHeight > 0) {
              setMapSelectionSheetHeight(Math.round(nextHeight));
            }
          }}
          style={[
            styles.mapSelectionSheet,
            selectionSheetTranslateY ? { transform: [{ translateY: selectionSheetTranslateY }] } : null,
          ]}
        >
          {mapSelectionError ? (
            <Text style={[styles.mapResultStatus, styles.mapSelectionError]}>{mapSelectionError}</Text>
          ) : null}
          <View
            style={[
              styles.mapSelectionListWrap,
              { height: pinListViewportHeight },
            ]}
          >
            <ScrollView
              contentContainerStyle={
                isPinListScrollable ? styles.mapSelectionScrollContent : undefined
              }
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={(_, contentHeight) => {
                if (Number.isFinite(contentHeight) && contentHeight > 0) {
                  setMapSelectionContentHeight(contentHeight);
                }
              }}
              onLayout={(event) => {
                const nextHeight = event?.nativeEvent?.layout?.height;
                if (Number.isFinite(nextHeight) && nextHeight > 0) {
                  setMapSelectionViewportHeight(nextHeight);
                }
              }}
              onScroll={(event) => {
                const offsetY = event?.nativeEvent?.contentOffset?.y;
                if (Number.isFinite(offsetY)) {
                  setMapSelectionScrollOffset(offsetY);
                }
              }}
              ref={mapSelectionScrollRef}
              scrollEnabled={isPinListScrollable}
              scrollEventThrottle={16}
              showsVerticalScrollIndicator={false}
              style={styles.mapSelectionList}
            >
              {mapSelectedResults.map((result, index) => {
                const isSelected = index === selectedMapResultIndex;
                const address = result.address || result.roadAddress;
                return (
                  <Pressable
                    accessibilityRole="button"
                    key={`${result.id ?? result.name}-${address}-${index}`}
                    onPress={() => setSelectedMapResultIndex(index)}
                    style={[
                      styles.mapResultRow,
                      styles.mapSelectionResultRow,
                      isSelected && styles.mapSelectedResultRow,
                    ]}
                  >
                    <Text numberOfLines={1} style={styles.mapResultName}>
                      {result.name || address}
                    </Text>
                    {result.name && result.name !== address ? (
                      <Text numberOfLines={1} style={styles.mapResultAddress}>{address}</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            {isPinListScrollable ? (
              <View
                accessibilityLabel="업체 목록 스크롤바"
                pointerEvents="none"
                style={styles.mapSelectionScrollbarTrack}
                testID="pin-selection-scrollbar"
              >
                <View
                  style={[
                    styles.mapSelectionScrollbarThumb,
                    {
                      height: pinScrollbarThumbHeight,
                      transform: [{ translateY: pinScrollbarThumbTop }],
                    },
                  ]}
                />
              </View>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={!canApplyMapSelection}
            onPress={applyMapSelectedPlace}
            style={[
              styles.mapConfirmButton,
              !canApplyMapSelection && styles.mapConfirmButtonDisabled,
            ]}
          >
            <Text style={styles.mapConfirmButtonText}>이 위치로 선택</Text>
          </Pressable>
        </SelectionSheetContainer>
      ) : (
        <View pointerEvents="none" style={styles.mapBottomHintLayer}>
          {isMapLoading && MapLoadingOverlay ? <MapLoadingOverlay /> : null}
          {!hasMapSelection ? (
            <View style={styles.mapHintPill}>
              <Text style={styles.mapHintText}>지도를 탭하거나 검색해 주소를 선택하세요</Text>
            </View>
          ) : null}
        </View>
      )}

      {Modal ? (
        <Modal
          animationType="fade"
          onRequestClose={() => setIsLocationConsentVisible(false)}
          transparent
          visible={isLocationConsentVisible}
        >
          <View style={styles.decisionOverlay}>
            <View accessibilityViewIsModal style={styles.decisionCard}>
              <Text accessibilityRole="header" style={styles.decisionTitle}>현재 위치 사용</Text>
              <Text style={styles.decisionMessage}>
                지도가 현재 위치를 따라갑니다. 지도를 직접 움직이면 현재 위치만 표시합니다. 아이콘을 다시 누르면 현재 위치 사용이 꺼집니다.
              </Text>
              <View style={styles.decisionActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setIsLocationConsentVisible(false)}
                  style={styles.decisionSecondaryButton}
                >
                  <Text style={styles.decisionSecondaryButtonText}>나중에</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={acceptLocationConsent}
                  style={styles.decisionPrimaryButton}
                >
                  <Text style={styles.decisionPrimaryButtonText}>동의하고 사용</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

function AddressFormScreen({
  address,
  buttonLabel,
  initialAlias,
  isDeleting = false,
  isSubmitting = false,
  onBackPress,
  onChangeAddress,
  onDelete,
  onSubmit,
  title,
}) {
  const [alias, setAlias] = useState(initialAlias);
  const selectedAddress = {
    name: address?.name || "선택한 위치",
    detail: address?.detail || "",
  };

  return (
    <View style={styles.screen}>
      <ScreenHeader onBackPress={onBackPress} title={title} />
      <ScrollView
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        contentContainerStyle={styles.detailScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.detailContent}>
          <View style={styles.selectedAddressHeader}>
            <View style={styles.selectedAddressTextGroup}>
              <Text style={styles.selectedAddressName}>{selectedAddress.name}</Text>
              <Text style={styles.selectedAddressDetail}>{selectedAddress.detail}</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={onChangeAddress}
              style={styles.changeAddressButton}
            >
              <Text style={styles.changeAddressButtonText}>변경</Text>
            </Pressable>
          </View>
          <TextInput
            onChangeText={setAlias}
            placeholder="주소 01"
            placeholderTextColor={colors.gray06}
            style={styles.aliasInput}
            underlineColorAndroid="transparent"
            value={alias}
          />
        </View>
        <View style={styles.detailFooter}>
          <Pressable
            accessibilityRole="button"
            disabled={isSubmitting}
            onPress={() => onSubmit(alias.trim())}
            style={[styles.submitButton, isSubmitting && styles.disabledButton]}
          >
            <Text style={styles.submitButtonText}>
              {isSubmitting ? "등록중" : buttonLabel}
            </Text>
          </Pressable>
          {onDelete ? (
            <Pressable
              accessibilityRole="button"
              disabled={isDeleting}
              onPress={onDelete}
              style={[styles.deleteButton, isDeleting && styles.disabledButton]}
            >
              <Text style={styles.deleteButtonText}>
                {isDeleting ? "삭제중" : "주소 삭제"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

function ScreenHeader({ onBackPress, title }) {
  return (
    <Header
      BackIcon={ArrowLeftIcon}
      backButtonStyle={styles.backButton}
      backIconStyle={styles.backIcon}
      headerStyle={styles.headerBox}
      topSpacerStyle={styles.headerTopSpacer}
      showRightPlaceholder={false}
      onBackPress={onBackPress}
      title={title}
      titleStyle={styles.headerTitle}
      type="back"
    />
  );
}

function AddressCard({
  address,
  selectionOnly = false,
  isSettingCurrent = false,
  onCurrentPress,
  onEditPress,
}) {
  return (
    <Pressable
      accessibilityLabel={`${address.name} ${selectionOnly ? "선택" : "현재 주소로 설정"}`}
      accessibilityRole="button"
      disabled={isSettingCurrent}
      onPress={onCurrentPress}
      style={[styles.addressCard, isSettingCurrent && styles.disabledButton]}
    >
      <View style={styles.addressCardTextGroup}>
        <View style={styles.addressCardTitleRow}>
          <MapPinIcon active={address.isCurrent} />
          <Text numberOfLines={1} style={styles.addressCardTitle}>
            {address.name}
          </Text>
          {address.isCurrent ? (
            <View style={styles.currentAddressBadge}>
              <Text style={styles.currentAddressBadgeText}>
                현재 설정된 주소
              </Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={1} style={styles.addressCardDetail}>
          {address.detail}
        </Text>
      </View>
      {!selectionOnly ? <Pressable
        accessibilityLabel={`${address.name} 수정`}
        accessibilityRole="button"
        hitSlop={8}
        onPress={onEditPress}
        style={styles.addressEditButton}
      >
        <MemoIcon height={26} style={styles.addressMemoIcon} width={26} />
      </Pressable> : null}
    </Pressable>
  );
}

function MapPinIcon({ active = false }) {
  return (
    <Svg height={24} viewBox="0 0 24 24" width={24}>
      <Path
        d="M12 2.5c-4.15 0-7.5 3.26-7.5 7.28 0 5.5 7.5 11.72 7.5 11.72s7.5-6.22 7.5-11.72C19.5 5.76 16.15 2.5 12 2.5Z"
        fill={active ? colors.gray08 : colors.gray05}
      />
      <Circle cx={12} cy={9.75} fill={colors.white} r={3.1} />
    </Svg>
  );
}

function SearchIcon() {
  return (
    <Svg height={18} viewBox="0 0 18 18" width={18}>
      <Circle
        cx={8}
        cy={8}
        fill="none"
        r={5.5}
        stroke={colors.gray05}
        strokeWidth={1.6}
      />
      <Line
        stroke={colors.gray05}
        strokeLinecap="round"
        strokeWidth={1.6}
        x1={12.1}
        x2={15}
        y1={12.1}
        y2={15}
      />
    </Svg>
  );
}

function CloseIcon() {
  return (
    <Svg height={20} viewBox="0 0 20 20" width={20}>
      <Line
        stroke={colors.gray05}
        strokeLinecap="round"
        strokeWidth={1.8}
        x1={5}
        x2={15}
        y1={5}
        y2={15}
      />
      <Line
        stroke={colors.gray05}
        strokeLinecap="round"
        strokeWidth={1.8}
        x1={15}
        x2={5}
        y1={5}
        y2={15}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.gray01 },
  headerBox: {
    display: "flex",
    height: 54,
    paddingVertical: 0,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignSelf: "stretch",
    alignItems: "center",
    gap: 12,
    borderBottomColor: colors.gray03,
    backgroundColor: "#FCFDFE",
  },
  headerTopSpacer: { height: 0 },
  headerTitle: {
    fontFamily: "SUIT",
    fontSize: 20,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 20,
    letterSpacing: -0.2,
    color: colors.gray08,
  },
  backButton: { width: 24, height: 24 },
  backIcon: { width: 24, height: 24, aspectRatio: 1 },
  content: {
    paddingTop: 32,
    paddingHorizontal: 20,
    paddingBottom: 40,
    gap: 12,
  },
  addressCard: {
    width: "100%",
    minHeight: 76,
    paddingTop: 17,
    paddingRight: 18,
    paddingBottom: 17,
    paddingLeft: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
  },
  addressCardTextGroup: { flex: 1, minWidth: 0, paddingRight: 16, gap: 4 },
  addressCardTitleRow: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
  },
  addressCardTitle: {
    marginLeft: 5,
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22.4,
    color: colors.gray08,
  },
  currentAddressBadge: {
    marginLeft: 10,
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 100,
    backgroundColor: colors.sub,
  },
  currentAddressBadgeText: {
    fontFamily: "SUIT",
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 15.4,
    color: colors.main,
  },
  addressCardDetail: {
    marginLeft: 29,
    fontFamily: "SUIT",
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 15.4,
    color: colors.gray07,
  },
  addressEditButton: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  addressMemoIcon: { width: 26, height: 26, aspectRatio: 1 },
  addressAddCard: {
    width: "100%",
    height: 76,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.gray02,
  },
  searchMapLayer: {
    flex: 1,
  },
  searchMapHidden: {
    display: "none",
  },
  statusCard: {
    width: "100%",
    height: 76,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
  },
  statusText: {
    ...typography.caption01M,
    color: colors.gray06,
  },
  mapScreen: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colors.gray03,
  },
  mapCanvas: {
    flex: 1,
  },
  mapHeaderLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 4,
  },
  mapSearchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
    marginHorizontal: 16,
  },
  mapSearchInputWrap: {
    flex: 1,
    height: 46,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
    elevation: 2,
  },
  mapSearchInput: {
    ...singleLineInputStyle,
    flex: 1,
    minWidth: 0,
    height: "100%",
    marginLeft: 10,
    fontFamily: "SUIT",
    fontSize: 15,
    fontWeight: "600",
    color: colors.gray09,
  },
  currentLocationStatus: {
    marginTop: 8,
    marginHorizontal: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: colors.white,
    ...typography.caption01M,
    color: colors.gray08,
    elevation: 2,
  },
  mapResultPanel: {
    marginTop: 8,
    marginHorizontal: 16,
    maxHeight: 260,
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
    overflow: "hidden",
    elevation: 3,
  },
  mapResultList: {
    maxHeight: 256,
  },
  mapResultStatus: {
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18.2,
    color: colors.gray06,
  },
  mapSelectionError: {
    color: colors.point,
  },
  mapResultRow: {
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.gray03,
  },
  mapSelectedResultRow: {
    backgroundColor: colors.sub,
  },
  mapResultName: {
    fontFamily: "SUIT",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    color: colors.gray08,
  },
  mapResultAddress: {
    marginTop: 4,
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16.8,
    color: colors.gray07,
  },
  mapSelectionSheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: "65%",
    paddingTop: 12,
    paddingHorizontal: 16,
    paddingBottom: 24,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    backgroundColor: colors.white,
    elevation: 8,
  },
  mapSelectionListWrap: {
    position: "relative",
    width: "100%",
    marginBottom: 12,
  },
  mapSelectionList: {
    flex: 1,
    minHeight: 0,
  },
  mapSelectionScrollContent: {
    paddingRight: 12,
  },
  mapSelectionResultRow: {
    height: 68,
    justifyContent: "center",
  },
  mapSelectionScrollbarTrack: {
    position: "absolute",
    top: 6,
    bottom: 6,
    right: 2,
    width: 4,
    borderRadius: 2,
    backgroundColor: colors.gray03,
    overflow: "hidden",
  },
  mapSelectionScrollbarThumb: {
    width: 4,
    borderRadius: 2,
    backgroundColor: colors.gray06,
  },
  mapConfirmButton: {
    width: "100%",
    alignSelf: "stretch",
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.main,
  },
  mapConfirmButtonDisabled: {
    opacity: 0.5,
  },
  mapConfirmButtonText: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 22.4,
    color: colors.white,
  },
  mapBottomHintLayer: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 24,
    alignItems: "center",
  },
  mapHintPill: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: "rgba(34, 38, 41, 0.78)",
  },
  mapHintText: {
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
    color: colors.white,
  },
  decisionOverlay: {
    flex: 1,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(52, 56, 59, 0.36)",
  },
  decisionCard: {
    width: "100%",
    maxWidth: 328,
    padding: 24,
    borderRadius: 16,
    backgroundColor: colors.white,
  },
  decisionTitle: {
    fontFamily: "SUIT",
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 23.8,
    color: colors.gray09,
  },
  decisionMessage: {
    marginTop: 10,
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 21,
    color: colors.gray07,
  },
  decisionActions: {
    marginTop: 20,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
  },
  decisionSecondaryButton: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.gray03,
  },
  decisionSecondaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.gray07,
  },
  decisionPrimaryButton: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.main,
  },
  decisionPrimaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.white,
  },
  clearButton: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  detailScrollContent: { flexGrow: 1 },
  detailContent: { flexGrow: 1, paddingTop: 30, paddingHorizontal: 20 },
  selectedAddressHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  selectedAddressTextGroup: { flex: 1, minWidth: 0, paddingRight: 16 },
  selectedAddressName: {
    fontFamily: "SUIT",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    color: colors.gray08,
  },
  selectedAddressDetail: {
    marginTop: 5,
    fontFamily: "SUIT",
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 15.4,
    color: colors.gray07,
  },
  changeAddressButton: {
    height: 34,
    paddingHorizontal: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.gray05,
    borderRadius: 17,
    backgroundColor: colors.white,
  },
  changeAddressButtonText: {
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 16.8,
    color: colors.gray08,
  },
  aliasInput: {
    ...singleLineInputStyle,
    width: "100%",
    alignSelf: "stretch",
    height: 68,
    marginTop: 24,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "700",
    color: colors.gray09,
  },
  detailFooter: {
    paddingHorizontal: 20,
    paddingBottom: 34,
    gap: 16,
    backgroundColor: colors.gray01,
  },
  submitButton: {
    width: "100%",
    alignSelf: "stretch",
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.main,
  },
  submitButtonText: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 22.4,
    color: colors.white,
  },
  deleteButton: {
    width: "100%",
    alignSelf: "stretch",
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
  },
  disabledButton: {
    opacity: 0.7,
  },
  deleteButtonText: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 22.4,
    color: colors.point,
  },
});
