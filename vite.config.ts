import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

function verifyBenchmark(env: Record<string, string | undefined>): string | undefined {
  if (env.VITE_ENABLE_AUTO_FINALIZE !== 'true') return undefined
  const path = resolve(env.GRADEWISE_BENCHMARK_APPROVAL || 'benchmark/approval.json')
  const minimum = (value: unknown, threshold: number) => typeof value === 'number' && Number.isFinite(value) && value >= threshold - 1e-9
  try {
    const report = JSON.parse(readFileSync(path, 'utf8'))
    const metrics = report?.metrics
    if (report?.schemaVersion === 1 && report.approved === true &&
        typeof report.key === 'string' && /^[0-9a-f]{64}$/.test(report.key) &&
        env.VITE_RUBRIC_MODEL && report.rubricModel === env.VITE_RUBRIC_MODEL &&
        env.VITE_GRADE_MODEL && report.gradingModel === env.VITE_GRADE_MODEL &&
        minimum(report.paperCount, 3) && minimum(report.answerCount, 30) &&
        minimum(metrics?.autoReadablePaperRate, 0.9) && minimum(metrics?.autoTotalsWithinThreePointsRate, 0.95) &&
        minimum(metrics?.cloudRequestReductionRate, 0.3) &&
        typeof metrics?.hybridMaeIncreasePercentagePoints === 'number' &&
        Number.isFinite(metrics.hybridMaeIncreasePercentagePoints) && metrics.hybridMaeIncreasePercentagePoints <= 0.5 + 1e-9) {
      return report.key
    }
  } catch {
    // Missing or malformed approvals fail closed.
  }
  throw new Error('Automatic finalization requires a passing benchmark approval for both configured cloud models. See the README.')
}

export default defineConfig(({ mode }) => {
  const pages = mode === 'pages'
  const mobile = mode === 'mobile'
  const standalone = pages || mobile
  const env = standalone ? {} : loadEnv(mode, process.cwd(), ['VITE_', 'GRADEWISE_'])
  const benchmarkWaived = env.VITE_ENABLE_AUTO_FINALIZE === 'true'
    && env.GRADEWISE_WAIVE_AUTO_FINALIZE_BENCHMARK === 'true'
  const benchmarkKey = benchmarkWaived ? undefined : verifyBenchmark(env)
  return {
    ...(standalone && {
      base: pages ? '/gradewise-hybrid-ai/' : './',
      envDir: false,
      envPrefix: [],
      publicDir: false,
    }),
    ...(mobile && {
      resolve: { alias: [
        { find: /^pdfjs-dist$/, replacement: 'pdfjs-dist/legacy/build/pdf.mjs' },
        { find: /^pdfjs-dist\/build\/pdf\.worker\.min\.mjs/, replacement: 'pdfjs-dist/legacy/build/pdf.worker.min.mjs' },
      ] },
    }),
    plugins: [react()],
    define: {
      'import.meta.env.VITE_BENCHMARK_KEY': JSON.stringify(benchmarkKey) ?? 'undefined',
      'import.meta.env.VITE_AUTO_FINALIZE_ALLOWED': JSON.stringify(benchmarkWaived || Boolean(benchmarkKey)),
    },
    build: {
      ...(pages && { outDir: 'dist-pages' }),
      ...(mobile && { outDir: 'dist-mobile' }),
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/node_modules/pdfjs-dist/')) return 'pdf-reader'
            if (id.includes('/node_modules/pdf-lib/') || id.includes('/node_modules/@pdf-lib/')) return 'pdf-export'
            if (id.includes('/node_modules/firebase/') || id.includes('/node_modules/@firebase/')) {
              if (id.includes('/firestore/')) return 'firestore'
              if (id.includes('/auth/')) return 'firebase-auth'
              return 'firebase-runtime'
            }
          },
        },
      },
    },
  }
})
