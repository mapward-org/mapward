/** Мемоизация по ссылке аргумента: дерево файлов неизменяемо, поэтому один и тот же узел — тот же ответ. */
export function memoize<A extends object, R>(fn: (arg: A) => R): (arg: A) => R {
  const cache = new WeakMap<A, R>();
  return (arg: A) => {
    if (cache.has(arg)) return cache.get(arg) as R;
    const result = fn(arg);
    cache.set(arg, result);
    return result;
  };
}
