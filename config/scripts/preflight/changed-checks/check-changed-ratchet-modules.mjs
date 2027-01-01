import { MAIN_BLOCKING_RATCHETS } from '../../static-analysis/ratchet-runner/run-ratchets.mjs'

const FILE_COUNT_RATCHETS = [
  'check-layout-writer-ratchets.mjs',
  'check-recurring-timer-ratchet.mjs',
  'check-render-path-translate-ratchet.mjs'
]

const CLONE_CACHED_RATCHETS = [
  ...FILE_COUNT_RATCHETS,
  ...MAIN_BLOCKING_RATCHETS,
  'check-mobile-react-compiler-hazard-ratchet.mjs',
  'check-older-host-reply-ratchet.mjs',
  'check-react-compiler-compat-ratchet.mjs',
  'check-render-write-ratchet.mjs',
  'check-unused-export-ratchet.mjs',
  'check-whole-hot-map-selector-ratchet.mjs',
  'check-zod-prefer-lazy-ratchet.mjs'
]

// Shared analysis modules select every ratchet built on them.
export const RATCHET_SHARED_MODULES = {
  'config/scripts/static-analysis/process-boundaries/gated-call-use-collector.mjs': [
    ...MAIN_BLOCKING_RATCHETS,
    'check-main-sync-spawn-ratchet.mjs',
    'check-recurring-timer-ratchet.mjs'
  ],
  ...Object.fromEntries(
    [
      'event-loop-source-facts.mjs',
      'event-loop-source-text.mjs',
      'main-blocking-declarations.mjs',
      'main-blocking-import-graph.mjs'
    ].map((module) => [
      `config/scripts/static-analysis/process-boundaries/${module}`,
      [...MAIN_BLOCKING_RATCHETS]
    ])
  ),
  ...Object.fromEntries(
    ['repo-import-graph.mjs', 'repo-source-resolver.mjs', 'source-import-scan.mjs'].map(
      (module) => [
        `config/scripts/static-analysis/process-boundaries/${module}`,
        [...MAIN_BLOCKING_RATCHETS, 'check-runtime-electron-ratchet.mjs']
      ]
    )
  ),
  'config/scripts/static-analysis/process-boundaries/main-blocking-helper-propagation.mjs': [
    'check-main-blocking-helper-ratchet.mjs'
  ],
  'config/scripts/static-analysis/process-boundaries/sqlite-call-use-collector.mjs': [
    'check-main-blocking-api-ratchet.mjs',
    'check-main-blocking-helper-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/mobile-module-graph.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-render-write-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-render-ownership-hazards.mjs':
    ['check-mobile-react-compiler-hazard-ratchet.mjs'],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-hazards.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/scripts/static-analysis/clone-result-cache/clone-result-cache.mjs': CLONE_CACHED_RATCHETS,
  'config/scripts/static-analysis/clone-result-cache/analysis-signature.mjs': CLONE_CACHED_RATCHETS,
  'config/scripts/static-analysis/clone-result-cache/cached-file-counts.mjs': FILE_COUNT_RATCHETS,
  'config/scripts/static-analysis/structural-scan/indexed-file-scan.mjs': [
    'check-whole-hot-map-selector-ratchet.mjs',
    'check-zod-prefer-lazy-ratchet.mjs'
  ],
  'config/scripts/static-analysis/structural-scan/cached-oxlint-counts.mjs': [
    'check-whole-hot-map-selector-ratchet.mjs',
    'check-zod-prefer-lazy-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-facts-cache.mjs': [
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-file-facts.mjs': [
    'check-react-compiler-compat-ratchet.mjs'
  ],
  'config/react-compiler-uncompiled-files.txt': ['check-react-compiler-compat-ratchet.mjs'],
  'config/scripts/localization/reactive-translate/render-path-translate.mjs': [
    'check-mobile-react-compiler-hazard-ratchet.mjs',
    'check-render-write-ratchet.mjs',
    'check-render-path-translate-ratchet.mjs'
  ]
}
