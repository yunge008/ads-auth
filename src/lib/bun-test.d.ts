// src/**/*.test.ts 用 `bun test` 跑，但 tsconfig 的 types 只有 vite/client，
// 项目也没装 @types/bun，tsc/tsgo 解析不到 "bun:test"。
// 这里只声明测试实际用到的入口，不引入 bun/node 的全局类型。
declare module "bun:test" {
  type TestFn = () => void | Promise<void>;

  interface Matchers {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeNull(): void;
    toContain(expected: unknown): void;
    toMatchObject(expected: unknown): void;
    toBeCloseTo(expected: number, digits?: number): void;
    toHaveLength(length: number): void;
    toThrow(message?: string | RegExp): void;
    readonly not: Matchers;
    readonly resolves: Matchers;
    readonly rejects: Matchers;
  }

  export function expect(value: unknown): Matchers;
  export function describe(name: string, fn: TestFn): void;
  export function test(name: string, fn: TestFn): void;
  export function it(name: string, fn: TestFn): void;
  export function beforeAll(fn: TestFn): void;
  export function afterAll(fn: TestFn): void;
  export function beforeEach(fn: TestFn): void;
  export function afterEach(fn: TestFn): void;
}
