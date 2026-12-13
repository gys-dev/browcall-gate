module.exports = {
  displayName: 'gpt-auto-api',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleNameMapper: {
    '^interfaces$': '<rootDir>/../../packages/interfaces/src/index.ts',
    '^interfaces/(.*)$': '<rootDir>/../../packages/interfaces/src/$1',
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/apps/gpt-auto-api',
};
