import { routes } from "./src/navigation/routes";
import { getPathFromState, getStateFromPath } from "@react-navigation/native";

const credentialParamNames = new Set(["password", "accessToken", "refreshToken", "signupTokens"]);

function stripCredentialsFromPath(path) {
  const queryStart = path.indexOf("?");
  const hashStart = path.indexOf("#");
  if (queryStart < 0 || (hashStart >= 0 && hashStart < queryStart)) return path;

  const queryEnd = hashStart < 0 ? path.length : hashStart;
  const originalQuery = path.slice(queryStart + 1, queryEnd);
  const query = originalQuery.split("&").filter((param) => {
    try {
      return !credentialParamNames.has(decodeURIComponent(param.split("=", 1)[0]));
    } catch {
      return true;
    }
  }).join("&");

  if (query === originalQuery) return path;
  return path.slice(0, queryStart) + (query ? `?${query}` : "") + path.slice(queryEnd);
}

export const linking = {
  prefixes: ["oneta://", "exp+oneta://"],
  config: {
    screens: {
      [routes.welcome]: "welcome",
      [routes.login]: "login",
      [routes.oauthCallback]: "oauth/callback",
      [routes.signup]: "signup",
      [routes.termsAgreement]: "signup/consent",
      [routes.signupComplete]: "signup/complete",
      [routes.findPassword]: "find-password",
      [routes.home]: "home",
      [routes.customAlarm]: "home/custom-alarm",
      [routes.myPage]: "home/mypage",
      [routes.accountInfo]: "home/mypage/account-info",
      [routes.changePassword]: "home/mypage/change-password",
      [routes.inquiry]: "home/mypage/inquiry",
      [routes.notices]: "home/mypage/notices",
      [routes.noticeDetail]: "home/mypage/notices/detail",
      [routes.faqs]: "home/mypage/faqs",
      [routes.notifications]: "home/mypage/notifications",
      [routes.notificationSettings]: "home/mypage/notification-settings",
      [routes.notificationDetail]: "home/notification-detail",
      [routes.privacyPolicy]: "privacy",
      [routes.deleteAccount]: "delete-account",
      [routes.termsOfService]: "home/mypage/terms",
    },
  },
};

export function getPublicRouteFromPath(path) {
  const pathname = path.split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, "");
  if (pathname === "delete-account") return routes.deleteAccount;
  if (pathname === "oauth/callback") return routes.oauthCallback;
  return pathname === "privacy" || pathname === "home/mypage/privacy"
    ? routes.privacyPolicy
    : null;
}

export function createAppLinking(initialRouteName) {
  return {
    ...linking,
    getPathFromState(state, options) {
      return stripCredentialsFromPath(getPathFromState(state, options));
    },
    getStateFromPath(path, options) {
      const publicRoute = getPublicRouteFromPath(path);
      if (publicRoute && publicRoute !== routes.oauthCallback) {
        return { routes: [{ name: publicRoute }] };
      }
      const pathname = path.split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, "");
      if (!pathname || (pathname === "welcome" && initialRouteName !== routes.welcome)) {
        return { routes: [{ name: initialRouteName }] };
      }
      return getStateFromPath(stripCredentialsFromPath(path), options);
    },
  };
}
