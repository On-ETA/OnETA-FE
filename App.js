import React from "react";
import { NavigationContainer, useIsFocused } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { ActivityIndicator, BackHandler, Button, Platform, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  AccountInfoScreen,
  ChangePasswordScreen,
  CustomAlarmScreen,
  FaqsScreen,
  FindEmailPasswordScreen,
  HomeScreen,
  InquiryScreen,
  LoginScreen,
  MyPageScreen,
  NoticeDetailScreen,
  NoticesScreen,
  NotificationsScreen,
  NotificationSettingsScreen,
  OnboardingScreen,
  OnboardingIntroScreen,
  WelcomeScreen,
  PrivacyPolicyScreen,
  SignupCompleteScreen,
  SignupScreen,
  TermsAgreementScreen,
  TermsOfServiceScreen,
} from "./src/screens";
import { createAppLinking, getPublicRouteFromPath } from "./linking";
import { routes } from "./src/navigation/routes";
import { consumeAuthReturnRoute } from "./src/navigation/authReturn";
import { DeleteAccountScreen } from "./src/screens/DeleteAccountScreen";
import { DepotNotificationDetailScreen } from "./src/screens/home/custom-alarm/CustomAlarmEditScreen";
import { getArrivalNotificationById } from "./src/api/notifications/arrival";
import {
  clearAuthTokens,
  extractAuthTokens,
  getAccessToken,
  hydrateAuthTokens,
  setAuthTokens,
} from "./src/api/auth/tokens";
import { blurActiveElement } from "./src/utils/accessibility";
import { clearHomeCacheAsync, hydrateHomeCache } from "./src/api/homeCache";
import { cancelHomePreload, prefetchCustomAlarms, preloadHomeCache } from "./src/api/homePreload";
import { loadCachedMapCenter } from "./src/utils/mapCenterCache";
import { preloadNaverMap } from "./src/components/NaverMapView";
import { subscribeAuthRequired } from "./src/api/auth/authEvents";
import { reissueAuthTokens } from "./src/api/auth/reissue";
import { exchangeGoogleAuthCode } from "./src/api/google";
import { PushNotifications } from "./src/notifications/PushNotifications";
import { hydrateNotificationSettings } from "./src/notifications/alarmMode";
import { initializeScreenTransitions, NavigationScreenTransition } from "./src/components/ScreenTransition";
import { AppScreen } from "./src/components/AppScreen";
import { notificationNavigationRef, flushNotificationNavigation } from "./src/notifications/navigation";

const Stack = createNativeStackNavigator();
const scrollbarStyleId = "oneta-thin-scrollbar";

function GlobalScrollbarStyle() {
  React.useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      return undefined;
    }

    if (document.getElementById(scrollbarStyleId)) {
      return undefined;
    }

    const style = document.createElement("style");

    style.id = scrollbarStyleId;
    style.textContent = `
      * {
        scrollbar-width: thin;
        scrollbar-color: #B9C8D0 transparent;
      }

      *::-webkit-scrollbar {
        width: 4px;
        height: 4px;
      }

      *::-webkit-scrollbar-thumb {
        background-color: #B9C8D0;
        border-radius: 999px;
      }

      *::-webkit-scrollbar-track {
        background: transparent;
      }
    `;

    document.head.appendChild(style);

    return () => {
      style.remove();
    };
  }, []);

  return null;
}

function resetTo(navigation, name, params) {
  blurActiveElement();
  navigation.reset({
    index: 0,
    routes: [{ name, params }],
  });
}

function goBackOrReset(navigation, fallbackRoute = routes.home, params) {
  blurActiveElement();

  if (navigation.canGoBack()) {
    navigation.goBack();
    return;
  }

  resetTo(navigation, fallbackRoute, params);
}

function navigateTo(navigation, name, params) {
  blurActiveElement();
  navigation.navigate(name, params);
}

function useAndroidBackBehavior() {
  React.useEffect(() => {
    if (Platform.OS !== "android") {
      return undefined;
    }

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        const navigation = notificationNavigationRef;

        if (!navigation.isReady()) {
          return false;
        }

        const currentRouteName = navigation.getCurrentRoute()?.name;

        if (currentRouteName === routes.home) {
          return false;
        }

        if (navigation.canGoBack()) {
          blurActiveElement();
          navigation.goBack();
          return true;
        }

        if (getAccessToken()) {
          blurActiveElement();
          navigation.reset({
            index: 0,
            routes: [{ name: routes.home }],
          });
          return true;
        }

        return false;
      },
    );

    return () => {
      subscription.remove();
    };
  }, []);
}

function createHomeScreenNavigationProps(navigation) {
  return {
    onOpenAccountInfo: () => navigateTo(navigation, routes.accountInfo),
    onOpenContact: () => navigateTo(navigation, routes.inquiry),
    onOpenFaqs: () => navigateTo(navigation, routes.faqs),
    onOpenNotices: () => navigateTo(navigation, routes.notices),
    onOpenNotifications: () => navigateTo(navigation, routes.notifications),
    onOpenNotificationSettings: () => navigateTo(navigation, routes.notificationSettings),
    onOpenPassword: () => navigateTo(navigation, routes.changePassword),
    onOpenPrivacy: () => navigateTo(navigation, routes.privacyPolicy),
    onOpenTerms: () => navigateTo(navigation, routes.termsOfService),
    onLogoutComplete: () => resetTo(navigation, routes.login),
    onWithdrawComplete: () => resetTo(navigation, routes.login),
    onTabPress: (tabKey) => {
      if (tabKey === "home") {
        navigateTo(navigation, routes.home);
        return true;
      }

      if (tabKey === "myPage") {
        navigateTo(navigation, routes.myPage);
        return true;
      }

      return false;
    },
  };
}

function useAuthenticatedRoute(navigation, route, { preload = false, renderExistingSession = true } = {}) {
  const accessToken = route?.params?.accessToken;
  const refreshToken = route?.params?.refreshToken;
  const [isReady, setIsReady] = React.useState(() =>
    renderExistingSession && !accessToken && Boolean(getAccessToken()),
  );
  const didPreloadRef = React.useRef(false);

  React.useEffect(() => {
    let isActive = true;

    async function prepareAuthenticatedRoute() {
      try {
        if (accessToken) {
          await cancelHomePreload();
          await setAuthTokens({ accessToken, refreshToken }, { persist: true });
          await clearHomeCacheAsync();

          if (preload && !didPreloadRef.current) {
            didPreloadRef.current = true;
            preloadHomeCache().catch(() => null);
          }

          if (isActive) {
            setIsReady(true);
          }
          return;
        }

        if (getAccessToken()) {
          if (preload && !didPreloadRef.current) {
            didPreloadRef.current = true;
            preloadHomeCache().catch(() => null);
          }

          if (isActive) {
            setIsReady(true);
          }
          return;
        }

        resetTo(navigation, routes.login);
      } catch (error) {
        if (!isActive || error?.name === "AbortError") {
          return;
        }

        resetTo(navigation, routes.login);
      }
    }

    const unsubscribeAuthRequired = subscribeAuthRequired(() => {
      resetTo(navigation, routes.login);
    });

    prepareAuthenticatedRoute();

    return () => {
      isActive = false;
      unsubscribeAuthRequired();
    };
  }, [accessToken, refreshToken, navigation, preload]);

  return isReady;
}

const GOOGLE_CONFLICT_MESSAGE =
  "이미 등록된 이메일입니다. 이메일/비밀번호로 로그인해주세요.";

function getGoogleSignupConflictMessage(params = {}) {
  const status = String(params.status ?? params.statusCode ?? "");
  const code = params.code ?? params.errorCode;
  const message = params.message ?? params.errorMessage;
  const error = params.error ?? params.errorName;
  const hasConflictStatus =
    status === "409" || error === "SC_CONFLICT" || (!status && !error);

  if (code === "C002" && hasConflictStatus) {
    return message || GOOGLE_CONFLICT_MESSAGE;
  }

  return "";
}

function WelcomeRoute({ navigation }) {
  return (
    <WelcomeScreen
      onSignupPress={() => navigateTo(navigation, routes.signup)}
      onLoginPress={() => navigateTo(navigation, routes.login)}
    />
  );
}

function LoginRoute({ navigation, route }) {
  return (
    <LoginScreen
      initialEmail={route.params?.email}
      initialError={route.params?.loginError}
      initialRemember={route.params?.remember}
      onFindPasswordPress={() => navigateTo(navigation, routes.findPassword)}
      onLoginPress={() => resetTo(navigation, routes.home)}
      onSignupPress={() => navigateTo(navigation, routes.signup)}
    />
  );
}

function SignupRoute({ navigation }) {
  return (
    <SignupScreen
      onBackPress={() => goBackOrReset(navigation, routes.welcome)}
      onNextPress={({ email, tempId }) =>
        navigateTo(navigation, routes.termsAgreement, {
          email,
          tempId,
        })
      }
    />
  );
}

function TermsAgreementRoute({ navigation, route }) {
  const googleConflictMessage = getGoogleSignupConflictMessage(route.params);
  const tempId = route.params?.tempId;
  const signupTokens =
    route.params?.signupTokens ??
    (route.params?.accessToken
      ? {
          accessToken: route.params.accessToken,
          refreshToken: route.params.refreshToken,
        }
      : undefined);

  React.useEffect(() => {
    if (!googleConflictMessage) {
      return;
    }

    resetTo(navigation, routes.login, {
      loginError: googleConflictMessage,
    });
  }, [googleConflictMessage, navigation]);

  if (googleConflictMessage) {
    return null;
  }

  return (
    <TermsAgreementScreen
      onBackPress={() => goBackOrReset(
        navigation,
        route.params?.signupProvider === "google" ? routes.login : routes.signup,
      )}
      onConfirmPress={(response) => {
        const consentTokens = extractAuthTokens(response);

        resetTo(navigation, routes.signupComplete, {
          email: route.params?.email,
          signupTokens: consentTokens.accessToken ? consentTokens : signupTokens,
          signupProvider: route.params?.signupProvider,
        });
      }}
      signupTokens={signupTokens}
      tempId={tempId}
    />
  );
}

function SignupCompleteRoute({ navigation, route }) {
  return (
    <SignupCompleteScreen
      isSocialSignup={Boolean(route.params?.signupProvider)}
      onLoginPress={() => {
        if (route.params?.signupTokens?.accessToken) {
          resetTo(navigation, routes.home, route.params.signupTokens);
          return;
        }

        resetTo(navigation, routes.login, {
          email: route.params?.email,
          remember: true,
        });
      }}
    />
  );
}

function HomeRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route, { preload: true });
  const isFocused = useIsFocused();
  const homeScreenNavigationProps = React.useMemo(
    () => createHomeScreenNavigationProps(navigation),
    [navigation],
  );

  if (!isReady) {
    return null;
  }

  return (
    <HomeScreen
      isFocused={isFocused}
      backHandlingEnabled={isFocused}
      initialTab={route.params?.initialTab ?? "home"}
      initialHomeTab={route.params?.initialHomeTab}
      {...homeScreenNavigationProps}
    />
  );
}

function OAuthCallbackRoute({ navigation, route }) {
  const handledRef = React.useRef(false);

  React.useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const params = route.params ?? {};

    async function finishGoogleAuth() {
      const returnRoute = await consumeAuthReturnRoute().catch(() => null);
      const loginRoute = returnRoute === routes.deleteAccount ? routes.deleteAccount : routes.login;
      const callbackError =
        params.error_description ??
        params.errorMessage ??
        params.oauth2_auth_error ??
        (params.error ? "Google 인증이 취소되었거나 실패했습니다." : null) ??
        getGoogleSignupConflictMessage(params);

      if (callbackError) {
        resetTo(navigation, loginRoute, { loginError: callbackError });
        return;
      }

      if (!params.code) {
        resetTo(navigation, loginRoute, {
          loginError: "Google 로그인 응답을 확인할 수 없습니다. 다시 시도해 주세요.",
        });
        return;
      }

      try {
        const response = await exchangeGoogleAuthCode({ code: params.code });

        const data = response?.data ?? {};
        if (data.tempId !== undefined && data.tempId !== null) {
          if (returnRoute === routes.deleteAccount) {
            resetTo(navigation, routes.deleteAccount, { loginError: "가입된 Google 계정을 찾을 수 없습니다. 기존 계정으로 로그인해 주세요." });
            return;
          }
          resetTo(navigation, routes.termsAgreement, {
            tempId: data.tempId,
            signupProvider: "google",
          });
          return;
        }

        const authTokens = extractAuthTokens(response);
        if (!authTokens.accessToken || !authTokens.refreshToken) {
          throw new Error("Google 로그인 응답에 인증 정보가 없습니다.");
        }

        await cancelHomePreload();
        await setAuthTokens(authTokens, { persist: true });
        await clearHomeCacheAsync();
        if (!returnRoute || returnRoute === routes.home) {
          Promise.resolve(preloadHomeCache?.()).catch(() => null);
        }
        resetTo(navigation, returnRoute || routes.home);
      } catch (error) {
        resetTo(navigation, loginRoute, {
          loginError: error?.message || "Google 로그인에 실패했습니다. 다시 시도해 주세요.",
        });
      }
    }

    finishGoogleAuth();

  }, [navigation, route.params]);

  return null;
}

function CustomAlarmRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <AppScreen><CustomAlarmScreen /></AppScreen>
  );
}

function NotificationDetailRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);
  if (!isReady) return null;

  const { kind, notificationId } = route.params ?? {};
  const onBackPress = () => goBackOrReset(navigation, routes.home);
  if (kind === "depot") {
    return (
      <AppScreen>
        <DepotNotificationDetailScreen notificationId={notificationId} onBackPress={onBackPress} />
      </AppScreen>
    );
  }

  return (
    <RouteNotificationEdit
      key={`${kind}:${notificationId}`}
      kind={kind}
      notificationId={notificationId}
      onClose={onBackPress}
      navigation={navigation}
    />
  );
}

function RouteNotificationEdit({ kind, notificationId, onClose, navigation }) {
  const isFocused = useIsFocused();
  const [notification, setNotification] = React.useState(null);
  const [error, setError] = React.useState("");
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    getArrivalNotificationById({ id: notificationId, signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setNotification({ ...result, notificationId: result.notificationId ?? notificationId });
        }
      })
      .catch((failure) => {
        if (!controller.signal.aborted) {
          setError(failure?.message || "\uacbd\ub85c \uc54c\ub9bc\uc744 \ubd88\ub7ec\uc624\uc9c0 \ubabb\ud588\uc2b5\ub2c8\ub2e4.");
        }
      });
    return () => controller.abort();
  }, [attempt, notificationId]);

  if (!notification) {
    return (
      <AppScreen>
        {error ? (
          <>
            <Text accessibilityRole="alert">{error}</Text>
            <Button title="다시 시도" onPress={() => {
              setError("");
              setAttempt((value) => value + 1);
            }} />
          </>
        ) : <ActivityIndicator accessibilityLabel="경로 알림 불러오는 중" />}
        <Button title="뒤로" onPress={onClose} />
      </AppScreen>
    );
  }

  return (
    <HomeScreen
      isFocused={isFocused}
      backHandlingEnabled={isFocused}
      initialHomeTab={kind === "transit" ? "firstLast" : "customAlarm"}
      initialRouteEdit={{ kind, notification }}
      onCloseRouteEdit={onClose}
      {...createHomeScreenNavigationProps(navigation)}
    />
  );
}

function MyPageRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);
  const isFocused = useIsFocused();
  const homeScreenNavigationProps = React.useMemo(
    () => createHomeScreenNavigationProps(navigation),
    [navigation],
  );

  if (!isReady) {
    return null;
  }

  return (
    <MyPageScreen
      isFocused={isFocused}
      onBackPress={() => goBackOrReset(navigation, routes.home)}
      onProfilePress={homeScreenNavigationProps.onOpenAccountInfo}
      {...homeScreenNavigationProps}
    />
  );
}

function InquiryRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <InquiryScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function NoticesRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <NoticesScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
      onNoticePress={(notice) =>
        navigateTo(navigation, routes.noticeDetail, { notice })
      }
    />
  );
}

function FaqsRoute({ navigation }) {
  return (
    <FaqsScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function NoticeDetailRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <NoticeDetailScreen
      notice={route.params?.notice}
      onBackPress={() => goBackOrReset(navigation, routes.notices)}
    />
  );
}

function DeleteAccountRoute({ navigation, route }) {
  const [authenticated, setAuthenticated] = React.useState(() => Boolean(getAccessToken()));
  React.useEffect(() => subscribeAuthRequired(() => setAuthenticated(false)), []);

  const returnToDeletionLogin = async () => {
    await cancelHomePreload();
    await clearAuthTokens();
    await clearHomeCacheAsync();
    setAuthenticated(false);
    resetTo(navigation, routes.deleteAccount);
  };

  if (!authenticated) {
    return (
      <LoginScreen
        purposeText="계정 삭제를 위해 로그인해 주세요. 로그인 후 삭제 확인 화면으로 이동합니다."
        initialError={route.params?.loginError}
        authReturnRoute={routes.deleteAccount}
        preloadAfterLogin={false}
        showRemember={false}
        showSignup={false}
        initialRemember={false}
        onLoginPress={() => setAuthenticated(true)}
        onFindPasswordPress={() => navigateTo(navigation, routes.findPassword)}
      />
    );
  }

  return (
    <DeleteAccountScreen
      onCancelPress={returnToDeletionLogin}
      onCompletePress={returnToDeletionLogin}
    />
  );
}

function PrivacyPolicyRoute({ navigation }) {
  return (
    <PrivacyPolicyScreen
      onBackPress={() => goBackOrReset(navigation, getAccessToken() ? routes.myPage : routes.login)}
    />
  );
}

function TermsOfServiceRoute({ navigation }) {
  return (
    <TermsOfServiceScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function NotificationsRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <NotificationsScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function NotificationSettingsRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <NotificationSettingsScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function AccountInfoRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <AccountInfoScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
      onConfirmPress={() => resetTo(navigation, routes.myPage)}
    />
  );
}

function ChangePasswordRoute({ navigation, route }) {
  const isReady = useAuthenticatedRoute(navigation, route);

  if (!isReady) {
    return null;
  }

  return (
    <ChangePasswordScreen
      onBackPress={() => goBackOrReset(navigation, routes.myPage)}
      onConfirmPress={() => goBackOrReset(navigation, routes.myPage)}
    />
  );
}

function FindPasswordRoute({ navigation }) {
  return (
    <FindEmailPasswordScreen
      onBackPress={() => goBackOrReset(navigation, routes.login)}
      onConfirmPress={() => resetTo(navigation, routes.home)}
    />
  );
}

export default function App() {
  React.useEffect(initializeScreenTransitions, []);
  const [isAuthHydrated, setIsAuthHydrated] = React.useState(false);
  const [isSplashComplete, setIsSplashComplete] = React.useState(false);
  const [hasSeenOnboarding, setHasSeenOnboarding] = React.useState(null);
  const [savedStartupComplete, setSavedStartupComplete] = React.useState(false);
  const [onboardingStep, setOnboardingStep] = React.useState(0);
  const [initialRouteName, setInitialRouteName] = React.useState(routes.welcome);
  const skipStartupScreens = savedStartupComplete || initialRouteName === routes.home;
  const publicStartupRoute = React.useMemo(() => (
    Platform.OS === "web" && typeof window !== "undefined"
      ? getPublicRouteFromPath(window.location.pathname)
      : null
  ), []);
  const startupRouteName = publicStartupRoute || (initialRouteName === routes.home
    ? routes.home
    : skipStartupScreens ? routes.login : routes.welcome);
  const appLinking = React.useMemo(() => createAppLinking(startupRouteName), [startupRouteName]);

  useAndroidBackBehavior();

  React.useEffect(() => {
    let isActive = true;
    AsyncStorage.getItem("oneta.onboardingComplete")
      .then(value => {
        if (isActive) {
          setSavedStartupComplete(value === "true");
          setHasSeenOnboarding(value === "true");
        }
      })
      .catch(() => { if (isActive) setHasSeenOnboarding(false); });
    return () => { isActive = false; };
  }, []);

  React.useEffect(() => {
    const timeout = setTimeout(() => setIsSplashComplete(true), 1500);
    return () => clearTimeout(timeout);
  }, []);

  React.useEffect(() => {
    let isActive = true;

    Promise.resolve(preloadNaverMap?.()).catch(() => null);
    Promise.resolve(hydrateNotificationSettings?.()).catch(() => null);
    Promise.all([
      hydrateAuthTokens(),
      Promise.resolve(hydrateHomeCache?.()).catch(() => null),
      Promise.resolve(loadCachedMapCenter?.()).catch(() => null),
    ])
      .then(async ([{ accessToken, refreshToken }]) => {
        if (!accessToken && !refreshToken) {
          return null;
        }

        if (!accessToken && refreshToken) {
          try {
            await reissueAuthTokens({ refreshToken });
            return getAccessToken();
          } catch {
            return null;
          }
        }

        return accessToken;
      })
      .then((accessToken) => {
        if (!isActive) {
          return;
        }

        setInitialRouteName(accessToken ? routes.home : routes.welcome);
        if (accessToken) {
          AsyncStorage.setItem("oneta.onboardingComplete", "true").catch(() => null);
          Promise.resolve(prefetchCustomAlarms?.({ revalidateCached: true })).catch(() => null);
        }
      })
      .catch(() => {
        if (isActive) {
          setInitialRouteName(routes.welcome);
        }
      })
      .finally(() => {
        if (isActive) {
          setIsAuthHydrated(true);
        }
      });

    return () => {
      isActive = false;
    };
  }, []);

  // Read the saved preference before painting so returning users never see a logo flash.
  if (publicStartupRoute !== routes.privacyPolicy && (hasSeenOnboarding === null || !isAuthHydrated)) {
    return null;
  }

  if (!publicStartupRoute && !skipStartupScreens && !isSplashComplete) {
    return (
      <SafeAreaProvider>
        <OnboardingScreen />
      </SafeAreaProvider>
    );
  }

  if (!publicStartupRoute && !hasSeenOnboarding && initialRouteName === routes.welcome) {
    return (
      <SafeAreaProvider>
        <OnboardingIntroScreen
          step={onboardingStep}
          onBackPress={() => setOnboardingStep(Math.max(0, onboardingStep - 1))}
          onNextPress={() => {
            if (onboardingStep < 2) {
              setOnboardingStep(onboardingStep + 1);
              return;
            }
            setHasSeenOnboarding(true);
            AsyncStorage.setItem("oneta.onboardingComplete", "true").catch(() => null);
          }}
        />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <GlobalScrollbarStyle />
      <NavigationContainer
        linking={appLinking}
        ref={notificationNavigationRef}
        onReady={flushNotificationNavigation}
        onStateChange={flushNotificationNavigation}
      >
        <Stack.Navigator
          initialRouteName={startupRouteName}
          screenLayout={({ children }) => (
            <NavigationScreenTransition>{children}</NavigationScreenTransition>
          )}
          screenOptions={{
            headerShown: false,
            animation: "none",
          }}
        >
          <Stack.Screen component={WelcomeRoute} name={routes.welcome} />
          <Stack.Screen component={LoginRoute} name={routes.login} />
          <Stack.Screen component={DeleteAccountRoute} name={routes.deleteAccount} />
          <Stack.Screen component={OAuthCallbackRoute} name={routes.oauthCallback} />
          <Stack.Screen component={SignupRoute} name={routes.signup} />
          <Stack.Screen
            component={TermsAgreementRoute}
            name={routes.termsAgreement}
          />
          <Stack.Screen
            component={SignupCompleteRoute}
            name={routes.signupComplete}
          />
          <Stack.Screen component={HomeRoute} name={routes.home} />
          <Stack.Screen component={NotificationDetailRoute} name={routes.notificationDetail} />
          <Stack.Screen component={CustomAlarmRoute} name={routes.customAlarm} />
          <Stack.Screen component={MyPageRoute} name={routes.myPage} />
          <Stack.Screen component={InquiryRoute} name={routes.inquiry} />
          <Stack.Screen component={NoticesRoute} name={routes.notices} />
          <Stack.Screen component={FaqsRoute} name={routes.faqs} />
          <Stack.Screen
            component={NoticeDetailRoute}
            name={routes.noticeDetail}
          />
          <Stack.Screen
            component={PrivacyPolicyRoute}
            name={routes.privacyPolicy}
          />
          <Stack.Screen
            component={TermsOfServiceRoute}
            name={routes.termsOfService}
          />
          <Stack.Screen
            component={NotificationsRoute}
            name={routes.notifications}
          />
          <Stack.Screen
            component={NotificationSettingsRoute}
            name={routes.notificationSettings}
          />
          <Stack.Screen component={AccountInfoRoute} name={routes.accountInfo} />
          <Stack.Screen
            component={ChangePasswordRoute}
            name={routes.changePassword}
          />
          <Stack.Screen component={FindPasswordRoute} name={routes.findPassword} />
        </Stack.Navigator>
      </NavigationContainer>
      <PushNotifications />
    </SafeAreaProvider>
  );
}
