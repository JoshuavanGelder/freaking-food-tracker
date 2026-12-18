// Het buildnummer van GitHub Actions wordt het versienummer van de app,
// zodat elke nieuwe APK netjes over de vorige heen installeert.
const build = Number(process.env.GITHUB_RUN_NUMBER || 1);

module.exports = {
  expo: {
    name: 'Freaking Food Tracker',
    slug: 'freaking-food-tracker',
    // Voor inloggen met Google: Supabase stuurt terug naar freakingfoodtracker://login.
    scheme: 'freakingfoodtracker',
    version: `0.1.${build}`,
    // Voor de update-melding: het buildnummer van deze app (zie src/update.ts).
    extra: { build },
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    backgroundColor: '#F6F5F1',
    android: {
      package: 'nl.freakingfoodtracker.app',
      versionCode: build,
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.png',
        backgroundColor: '#15803D',
      },
      softwareKeyboardLayoutMode: 'resize',
      // expo-media-library gebruiken we alleen om een gemaakte foto te bewaren: de app hoeft je andere foto's niet te zien.
      blockedPermissions: ['android.permission.READ_MEDIA_VISUAL_USER_SELECTED', 'android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO', 'android.permission.READ_MEDIA_AUDIO'],
    },
    plugins: [
      [
        'expo-camera',
        {
          cameraPermission: 'Freaking Food Tracker gebruikt de camera om barcodes van producten te scannen.',
          recordAudioAndroid: false,
        },
      ],
      'expo-font',
      [
        'expo-image-picker',
        {
          cameraPermission: 'Freaking Food Tracker gebruikt de camera om barcodes te scannen en je eten te fotograferen.',
          microphonePermission: false,
        },
      ],
      ['expo-media-library', { granularPermissions: [] }],
      // Deze drie vraagt 'expo install --fix' (nieuwere Expo-tool) om in de config te staan; zonder faalt de build.
      'expo-sharing',
      'expo-status-bar',
      'expo-web-browser',
    ],
  },
};
