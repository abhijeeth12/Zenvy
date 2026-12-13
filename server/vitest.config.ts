import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/zenvy_test',
      JWT_SECRET: 'test-jwt-secret-at-least-32-characters-long',
      RAZORPAY_KEY_ID: 'rzp_test_unit',
      RAZORPAY_KEY_SECRET: 'razorpay_unit_test_secret_value',
      RAZORPAY_WEBHOOK_SECRET: 'razorpay_webhook_unit_test_secret',
    },
  },
});
