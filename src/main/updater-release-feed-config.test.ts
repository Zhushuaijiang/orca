import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  resolveAppReleaseFeedConfigSync,
  resolveReleaseFeedConfig
} from './updater-release-feed-config'

function writePackageJson(contents: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-release-feed-'))
  const path = join(dir, 'package.json')
  writeFileSync(path, JSON.stringify(contents), 'utf8')
  return path
}

function writePackageJsonDir(contents: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-release-feed-app-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify(contents), 'utf8')
  return dir
}

describe('resolveReleaseFeedConfig', () => {
  it('defaults to the public GitHub release feed', async () => {
    expect(await resolveReleaseFeedConfig(undefined, {})).toEqual({
      mode: 'github',
      atomUrl: 'https://github.com/stablyai/orca/releases.atom',
      downloadBaseUrl: 'https://github.com/stablyai/orca/releases/download',
      latestDownloadUrl: 'https://github.com/stablyai/orca/releases/latest/download'
    })
  })

  it('disables release checks from packaged metadata', async () => {
    const packageJsonPath = writePackageJson({
      orca: { releaseFeed: { mode: 'disabled' } }
    })

    expect(await resolveReleaseFeedConfig(packageJsonPath, {})).toEqual({ mode: 'disabled' })
  })

  it('lets environment variables override packaged feed metadata', async () => {
    const packageJsonPath = writePackageJson({
      orca: { releaseFeed: { mode: 'disabled' } }
    })

    expect(
      await resolveReleaseFeedConfig(packageJsonPath, {
        ORCA_RELEASE_FEED_MODE: 'github',
        ORCA_RELEASE_ATOM_URL: 'https://updates.example.test/releases.atom',
        ORCA_RELEASE_DOWNLOAD_BASE_URL: 'https://updates.example.test/releases/download',
        ORCA_RELEASE_LATEST_DOWNLOAD_URL: 'https://updates.example.test/releases/latest/download'
      })
    ).toEqual({
      mode: 'github',
      atomUrl: 'https://updates.example.test/releases.atom',
      downloadBaseUrl: 'https://updates.example.test/releases/download',
      latestDownloadUrl: 'https://updates.example.test/releases/latest/download'
    })
  })
})

describe('resolveAppReleaseFeedConfigSync', () => {
  it('reads packaged disabled metadata without awaiting', () => {
    const appPath = writePackageJsonDir({ orca: { releaseFeed: { mode: 'disabled' } } })

    expect(resolveAppReleaseFeedConfigSync(() => appPath, {})).toEqual({ mode: 'disabled' })
  })

  it('defaults to the public GitHub feed when package.json is missing', () => {
    const appPath = mkdtempSync(join(tmpdir(), 'orca-release-feed-empty-'))

    expect(resolveAppReleaseFeedConfigSync(() => appPath, {})).toEqual({
      mode: 'github',
      atomUrl: 'https://github.com/stablyai/orca/releases.atom',
      downloadBaseUrl: 'https://github.com/stablyai/orca/releases/download',
      latestDownloadUrl: 'https://github.com/stablyai/orca/releases/latest/download'
    })
  })

  it('survives an unreadable app path without throwing', () => {
    expect(
      resolveAppReleaseFeedConfigSync(() => {
        throw new Error('app path unavailable')
      }, {})
    ).toEqual({
      mode: 'github',
      atomUrl: 'https://github.com/stablyai/orca/releases.atom',
      downloadBaseUrl: 'https://github.com/stablyai/orca/releases/download',
      latestDownloadUrl: 'https://github.com/stablyai/orca/releases/latest/download'
    })
  })

  it('lets environment variables override packaged metadata', () => {
    const appPath = writePackageJsonDir({ orca: { releaseFeed: { mode: 'disabled' } } })

    expect(
      resolveAppReleaseFeedConfigSync(() => appPath, { ORCA_RELEASE_FEED_MODE: 'github' })
    ).toEqual({
      mode: 'github',
      atomUrl: 'https://github.com/stablyai/orca/releases.atom',
      downloadBaseUrl: 'https://github.com/stablyai/orca/releases/download',
      latestDownloadUrl: 'https://github.com/stablyai/orca/releases/latest/download'
    })
  })

  it('matches the async resolver for the same packaged metadata', async () => {
    const appPath = writePackageJsonDir({ orca: { releaseFeed: { mode: 'disabled' } } })

    expect(resolveAppReleaseFeedConfigSync(() => appPath, {})).toEqual(
      await resolveReleaseFeedConfig(join(appPath, 'package.json'), {})
    )
  })
})
