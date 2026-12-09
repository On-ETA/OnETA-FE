# Oneta-FE

## 실행 방법

프로젝트는 `package-lock.json`과 npm을 사용합니다. Windows에서는 아래 명령으로 설치하고 실행합니다.

```powershell
npm.cmd ci
npm.cmd run dev
```

웹 브라우저에서 실행하려면 `npm.cmd run web`을 사용합니다.

Expo 캐시를 지우고 다시 실행하려면 `npx.cmd expo start --clear`를 사용합니다.

Android 네이티브 설정은 `android/`에서 관리하고, iOS는 Expo 설정과 플러그인으로 빌드할 때 생성합니다.

## Android Gradle 동기화

SDK 58의 Gradle 9.4.1은 JDK 17로 실행합니다. VS Code에서는 작업 영역의
`java.import.gradle.java.home`에 로컬 JDK 17 설치 경로를 지정합니다.
Android Studio에서는 `android` 폴더를 열고 Gradle 설정에서 Gradle JDK로
JDK 17을 선택합니다. 터미널에서도 `JAVA_HOME`에 JDK 17 설치 경로를 지정합니다.

```powershell
cd android
.\gradlew.bat --version
.\gradlew.bat help
```

## Expo SDK 58에서 모바일 앱 실행

Node.js 24.12 이상인 Node 24 LTS 또는 Node 26 LTS를 사용합니다.
Expo Go에서는 `npx.cmd expo start --go`로 앱의 기본 화면을 확인할 수 있습니다.
Firebase 푸시 알림, 네이버 지도, 네이티브 Google 로그인은 새 ON-ETA 개발 빌드에서 사용할 수 있습니다.

```powershell
npx.cmd eas-cli build --platform ios --profile development
npx.cmd expo start --dev-client
```

Android 에뮬레이터나 연결된 Android 기기에는 `npm.cmd run android`로 개발 빌드를 설치할 수 있습니다.

## App Store Connect 업로드용 iOS 패키지

Apple Developer 팀의 배포 서명으로 App Store Connect용 `.ipa`를 생성합니다.
Windows에서도 EAS 클라우드 빌드를 요청할 수 있습니다.

```powershell
npm.cmd run build:ios:prod
```
