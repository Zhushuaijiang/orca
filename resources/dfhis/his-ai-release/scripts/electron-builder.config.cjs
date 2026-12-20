module.exports = {
  appId: 'com.dongfang.qc-client',
  productName: 'AI助手',
  copyright: 'Copyright © 2026 dongfang',
  asar: true,
  artifactName: 'qc-client-setup-${version}.${ext}',
  directories: { output: 'dist' },
  afterSign: 'scripts/after-sign-macos.js',
  icon: 'assets/icon',
  files: [
    '**/*', '!dist/**', '!node_modules/.cache/**', '!README_RESTORED.md',
    '!.gitignore', '!.npmrc', '!scripts/render-app-icons-electron.js', '!assets/.icon-*'
  ],
  extraMetadata: { qcClientEnv: 'prod' },
  mac: {
    icon: 'assets/icon.icns',
    category: 'public.app-category.medical',
    target: [{ target: 'zip', arch: ['arm64'] }]
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'assets/icon.ico',
    executableName: 'AI助手',
    publisherName: 'dongfang',
    requestedExecutionLevel: 'asInvoker',
    signAndEditExecutable: true
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'AI助手',
    installerIcon: 'assets/icon.ico',
    uninstallerIcon: 'assets/icon.ico',
    installerHeaderIcon: 'assets/icon.ico'
  }
};
