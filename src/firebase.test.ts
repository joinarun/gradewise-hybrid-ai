import { beforeEach, describe, expect, it, vi } from 'vitest'
import { signInErrorMessage, signInTeacher, watchTeacher, type Platform } from './firebase'

const auth = vi.hoisted(() => ({ signInWithEmailAndPassword: vi.fn(), signOut: vi.fn(), onIdTokenChanged: vi.fn() }))
vi.mock('firebase/auth', async importOriginal => ({ ...await importOriginal<typeof import('firebase/auth')>(), ...auth }))

const approvedEmail = 'approved-teacher-fixture@judges.gradewise.example'
const password = ' sample password '

function makePlatform(options?: {
  emailVerified?: boolean
  signInProvider?: string
  claims?: Record<string, unknown>
}) {
  const user = {
    uid: 'sample-teacher', email: approvedEmail, emailVerified: options?.emailVerified ?? true, displayName: 'Sample teacher',
    getIdTokenResult: vi.fn().mockResolvedValue({
      signInProvider: options?.signInProvider ?? 'password',
      claims: { schoolTeacher: true, email_verified: true, email: approvedEmail, ...options?.claims },
    }),
  }
  const platform = { auth: { currentUser: user }, recaptchaReady: Promise.resolve() } as unknown as Platform
  auth.signInWithEmailAndPassword.mockResolvedValue({ user })
  auth.onIdTokenChanged.mockImplementation((_auth, listener) => {
    void listener(user)
    return vi.fn()
  })
  return platform
}

beforeEach(() => {
  vi.resetAllMocks()
  auth.signOut.mockResolvedValue(undefined)
})

describe('GradeWise password sign-in', () => {
  it('waits for the managed reCAPTCHA configuration before sending credentials', async () => {
    const platform = makePlatform()
    let markReady!: () => void
    platform.recaptchaReady = new Promise<void>(resolve => { markReady = resolve })
    const signIn = signInTeacher(platform, 'Approved-Teacher-Fixture', password)
    expect(auth.signInWithEmailAndPassword).not.toHaveBeenCalled()
    markReady()
    await signIn
    expect(auth.signInWithEmailAndPassword).toHaveBeenCalledTimes(1)
  })

  it('normalizes a short alias and leaves the password untouched', async () => {
    const platform = makePlatform()
    await signInTeacher(platform, ' Approved-Teacher-Fixture ', password)
    expect(auth.signInWithEmailAndPassword).toHaveBeenCalledWith(platform.auth, approvedEmail, password)
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it('passes through a normalized full email and rejects invalid aliases locally', async () => {
    const platform = makePlatform()
    await signInTeacher(platform, ' Teacher@School.EXAMPLE ', password)
    expect(auth.signInWithEmailAndPassword).toHaveBeenCalledWith(platform.auth, 'teacher@school.example', password)
    await expect(signInTeacher(platform, 'demo..judge', password)).rejects.toThrow(/provided by your administrator/)
    expect(auth.signInWithEmailAndPassword).toHaveBeenCalledTimes(1)
  })

  it.each([
    { emailVerified: false }, { claims: { email_verified: false } }, { claims: { schoolTeacher: false } },
    { claims: { email: 'different@school.example' } }, { signInProvider: 'google.com' },
  ])('signs out sessions that fail the teacher claim checks (%j)', async options => {
    const platform = makePlatform(options)
    await expect(signInTeacher(platform, 'Approved-Teacher-Fixture', password)).rejects.toThrow(/provided by your administrator/)
    expect(auth.signOut).toHaveBeenCalledWith(platform.auth)
  })

  it.each([true, false, 'true', undefined])('reads the verified organizer role (%s)', async workspaceOrganizer => {
    const platform = makePlatform({ claims: { workspaceOrganizer } })
    const callback = vi.fn()
    const stop = watchTeacher(platform, callback)
    await vi.waitFor(() => expect(callback).toHaveBeenCalledWith(expect.objectContaining({ canViewActivity: workspaceOrganizer === true })))
    stop()
  })

  it('does not expose account existence and provides actionable network and reCAPTCHA errors', () => {
    const incorrect = signInErrorMessage({ code: 'auth/invalid-credential' })
    for (const code of ['auth/user-not-found', 'auth/user-disabled', 'auth/wrong-password', 'auth/blocking-cloud-function-error']) {
      expect(signInErrorMessage({ code })).toBe(incorrect)
    }
    expect(signInErrorMessage({ code: 'auth/network-request-failed' })).toMatch(/internet connection/)
    expect(signInErrorMessage({ code: 'auth/invalid-recaptcha-token' })).toMatch(/Allow reCAPTCHA/)
  })
})
