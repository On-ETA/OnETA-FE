const PRODUCTION_APS_PROFILES = new Set(["preview", "production"]);

function resolveApsEnvironment(buildProfile = process.env.EAS_BUILD_PROFILE) {
  return PRODUCTION_APS_PROFILES.has(buildProfile) ? "production" : "development";
}

module.exports = ({ config }) => ({
  ...config,
  ios: {
    ...config.ios,
    entitlements: {
      ...config.ios?.entitlements,
      "aps-environment": resolveApsEnvironment(),
    },
  },
});

module.exports.resolveApsEnvironment = resolveApsEnvironment;
