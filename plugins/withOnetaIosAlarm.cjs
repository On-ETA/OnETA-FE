const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withDangerousMod, withXcodeProject } = require("@expo/config-plugins");

const ALARM_SOUND_FILE = "oneta_alarm.wav";
const ALARM_MODULE_FILE = "OnetaIosAlarmModule.m";

const OBJC_MODULE_SOURCE = `#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <UserNotifications/UserNotifications.h>
#import <React/RCTBridgeModule.h>

static NSString *const kOnetaAlarmModeKey = @"oneta.notifications.alarmMode.v1";
static NSString *const kOnetaSoundVolumeKey = @"oneta.notifications.soundVolume.v1";
static NSString *const kOnetaVibrationEnabledKey = @"oneta.notifications.vibrationEnabled.v1";
static NSString *const kOnetaHeadsUpKey = @"oneta.notifications.headsUpEnabled.v1";
static NSString *const kOnetaAlarmIdentifier = @"oneta-latest-alarm";
static NSString *const kOnetaHeadsUpIdentifier = @"oneta-latest-headsup";
static NSString *const kOnetaAlarmSoundName = @"oneta_alarm.wav";

@interface OnetaIosAlarm : NSObject <RCTBridgeModule, AVAudioPlayerDelegate>
@property (nonatomic, strong) AVAudioPlayer *audioPlayer;
@end

@implementation OnetaIosAlarm

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (float)savedSoundVolume {
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  if ([defaults objectForKey:kOnetaSoundVolumeKey] == nil) {
    return 0.0f;
  }
  double raw = [defaults doubleForKey:kOnetaSoundVolumeKey];
  if (raw < 0.0) raw = 0.0;
  if (raw > 1.0) raw = 1.0;
  return (float)raw;
}

- (void)stopAudioInternal {
  if (self.audioPlayer) {
    self.audioPlayer.delegate = nil;
    [self.audioPlayer stop];
    self.audioPlayer = nil;
    NSError *sessionError = nil;
    [[AVAudioSession sharedInstance] setActive:NO
                                   withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation
                                         error:&sessionError];
  }
}

- (void)audioPlayerDidFinishPlaying:(AVAudioPlayer *)player successfully:(BOOL)flag {
  if (self.audioPlayer == player) {
    [self stopAudioInternal];
  }
}

- (void)audioPlayerDecodeErrorDidOccur:(AVAudioPlayer *)player error:(NSError *)error {
  if (self.audioPlayer == player) {
    [self stopAudioInternal];
  }
}

- (NSDictionary *)normalizedUserInfo:(NSDictionary *)data {
  NSMutableDictionary *userInfo = [NSMutableDictionary dictionary];
  if (data && [data isKindOfClass:[NSDictionary class]]) {
    [userInfo addEntriesFromDictionary:data];
  }
  if (!userInfo[@"gcm.message_id"]) {
    userInfo[@"gcm.message_id"] = [NSString stringWithFormat:@"local-%@", [[NSUUID UUID] UUIDString]];
  }
  return userInfo;
}

- (void)invalidate {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self stopAudioInternal];
  });
}

- (void)dealloc {
  if (_audioPlayer) {
    [_audioPlayer stop];
    _audioPlayer = nil;
  }
}

RCT_EXPORT_METHOD(setAlarmMode:(NSString *)mode) {
  NSString *safeMode = [mode isKindOfClass:[NSString class]] ? mode : @"default";
  NSString *normalized = [safeMode isEqualToString:@"persistent"] ? @"persistent" : @"default";
  [[NSUserDefaults standardUserDefaults] setObject:normalized forKey:kOnetaAlarmModeKey];
  [[NSUserDefaults standardUserDefaults] synchronize];
  if (![normalized isEqualToString:@"persistent"]) {
    [self cancelAlarm];
  }
}

RCT_EXPORT_METHOD(setSoundVolume:(double)volume) {
  double clamped = volume;
  if (clamped < 0.0) clamped = 0.0;
  if (clamped > 1.0) clamped = 1.0;
  [[NSUserDefaults standardUserDefaults] setDouble:clamped forKey:kOnetaSoundVolumeKey];
  [[NSUserDefaults standardUserDefaults] synchronize];
  dispatch_async(dispatch_get_main_queue(), ^{
    if (clamped <= 0.001) {
      [self stopAudioInternal];
    } else if (self.audioPlayer) {
      self.audioPlayer.volume = (float)clamped;
    }
  });
}

RCT_EXPORT_METHOD(setVibrationEnabled:(BOOL)enabled) {
  [[NSUserDefaults standardUserDefaults] setBool:enabled forKey:kOnetaVibrationEnabledKey];
  [[NSUserDefaults standardUserDefaults] synchronize];
}

RCT_EXPORT_METHOD(setHeadsUpEnabled:(BOOL)enabled) {
  [[NSUserDefaults standardUserDefaults] setBool:enabled forKey:kOnetaHeadsUpKey];
  [[NSUserDefaults standardUserDefaults] synchronize];
}

RCT_EXPORT_METHOD(presentHeadsUpNotification:(NSString *)title body:(NSString *)body data:(NSDictionary *)data) {
  NSString *safeTitle = [title isKindOfClass:[NSString class]] ? title : @"";
  NSString *safeBody = [body isKindOfClass:[NSString class]] ? body : @"";
  if (safeTitle.length == 0 && safeBody.length == 0) {
    return;
  }

  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center removeDeliveredNotificationsWithIdentifiers:@[kOnetaHeadsUpIdentifier]];
  [center removePendingNotificationRequestsWithIdentifiers:@[kOnetaHeadsUpIdentifier]];

  UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
  content.title = safeTitle.length > 0 ? safeTitle : @"ON-ETA 알림";
  content.body = safeBody;
  if ([self savedSoundVolume] > 0.001f) {
    content.sound = [UNNotificationSound defaultSound];
  }
  if (@available(iOS 15.0, *)) {
    content.interruptionLevel = UNNotificationInterruptionLevelActive;
  }
  content.userInfo = [self normalizedUserInfo:data];

  UNNotificationRequest *request =
      [UNNotificationRequest requestWithIdentifier:kOnetaHeadsUpIdentifier
                                           content:content
                                           trigger:nil];
  [center addNotificationRequest:request withCompletionHandler:nil];
}

- (void)playSoundWithLooping:(BOOL)looping {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self stopAudioInternal];
    float volume = [self savedSoundVolume];
    if (volume <= 0.001f) return;
    NSURL *soundUrl = [[NSBundle mainBundle] URLForResource:@"oneta_alarm" withExtension:@"wav"];
    if (!soundUrl) return;
    NSError *sessionError = nil;
    AVAudioSession *session = [AVAudioSession sharedInstance];
    [session setCategory:AVAudioSessionCategoryPlayback
             withOptions:AVAudioSessionCategoryOptionMixWithOthers
                   error:&sessionError];
    [session setActive:YES error:&sessionError];

    NSError *playerError = nil;
    AVAudioPlayer *player = [[AVAudioPlayer alloc] initWithContentsOfURL:soundUrl error:&playerError];
    if (!player || playerError) return;
    player.delegate = self;
    player.volume = volume;
    player.numberOfLoops = looping ? -1 : 0;
    [player prepareToPlay];
    [player play];
    self.audioPlayer = player;
  });
}

RCT_EXPORT_METHOD(startForegroundAlarm) {
  [self playSoundWithLooping:YES];
}

RCT_EXPORT_METHOD(playForegroundNotificationSound) {
  [self playSoundWithLooping:NO];
}

RCT_EXPORT_METHOD(stopForegroundAlarm) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self stopAudioInternal];
  });
}

RCT_EXPORT_METHOD(presentLocalAlarm:(NSString *)title body:(NSString *)body data:(NSDictionary *)data) {
  NSString *safeTitle = [title isKindOfClass:[NSString class]] ? title : @"";
  NSString *safeBody = [body isKindOfClass:[NSString class]] ? body : @"";
  if (safeTitle.length == 0 && safeBody.length == 0) {
    return;
  }

  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  // Remove previous delivered notifications so alarms never stack and always update to latest.
  [center removeAllDeliveredNotifications];
  [center removePendingNotificationRequestsWithIdentifiers:@[kOnetaAlarmIdentifier]];

  UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
  content.title = safeTitle.length > 0 ? safeTitle : @"ON-ETA 알람";
  content.body = safeBody;
  content.threadIdentifier = kOnetaAlarmIdentifier;
  if ([self savedSoundVolume] > 0.001f) {
    content.sound = [UNNotificationSound soundNamed:kOnetaAlarmSoundName];
  }
  content.userInfo = [self normalizedUserInfo:data];

  UNNotificationRequest *request =
      [UNNotificationRequest requestWithIdentifier:kOnetaAlarmIdentifier
                                           content:content
                                           trigger:nil];
  [center addNotificationRequest:request withCompletionHandler:nil];
}

RCT_EXPORT_METHOD(cancelAlarm) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self stopAudioInternal];
  });
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  NSArray<NSString *> *identifiers = @[kOnetaAlarmIdentifier, kOnetaHeadsUpIdentifier];
  [center removeDeliveredNotificationsWithIdentifiers:identifiers];
  [center removePendingNotificationRequestsWithIdentifiers:identifiers];
}

@end
`;

function projectHasFileNamed(project, fileName) {
  const fileRefs = project.pbxFileReferenceSection?.() ?? {};
  return Object.values(fileRefs).some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const rawPath = String(entry.path ?? "").replace(/^"|"$/g, "");
    const rawName = String(entry.name ?? "").replace(/^"|"$/g, "");
    return (
      rawName === fileName ||
      rawPath === fileName ||
      rawPath.endsWith(`/${fileName}`)
    );
  });
}

function withOnetaIosAlarm(config) {
  config = withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const iosRoot = modConfig.modRequest.platformProjectRoot;
      const projectName = modConfig.modRequest.projectName || "oneta";
      const appDir = path.join(iosRoot, projectName);

      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, ALARM_MODULE_FILE), OBJC_MODULE_SOURCE, "utf8");

      const soundSrc = path.join(projectRoot, "assets", "sounds", ALARM_SOUND_FILE);
      if (fs.existsSync(soundSrc)) {
        fs.copyFileSync(soundSrc, path.join(appDir, ALARM_SOUND_FILE));
      }
      return modConfig;
    },
  ]);

  config = withXcodeProject(config, (modConfig) => {
    let project = modConfig.modResults;
    const projectName = modConfig.modRequest.projectName || "oneta";

    const sourcePath = `${projectName}/${ALARM_MODULE_FILE}`;
    if (!projectHasFileNamed(project, ALARM_MODULE_FILE)) {
      project = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath: sourcePath,
        groupName: projectName,
        project,
      });
    }

    const soundPath = `${projectName}/${ALARM_SOUND_FILE}`;
    if (!projectHasFileNamed(project, ALARM_SOUND_FILE)) {
      project = IOSConfig.XcodeUtils.addResourceFileToGroup({
        filepath: soundPath,
        groupName: projectName,
        project,
        isBuildFile: true,
      });
    }

    modConfig.modResults = project;
    return modConfig;
  });

  return config;
}

module.exports = withOnetaIosAlarm;
module.exports.OBJC_MODULE_SOURCE = OBJC_MODULE_SOURCE;
