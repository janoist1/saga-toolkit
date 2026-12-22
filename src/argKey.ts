// Deduplication keys for takeAggregateAsync: two args get the same key only if they are structurally
// equal. A lossy key would hand one caller the result of another caller's request, so anything whose
// content can't be read (Map, File, FormData, functions…) is compared by identity instead.

let identitySeq = 0
const identities = new WeakMap<object, number>()

const identityOf = (value: object): string => {
    let id = identities.get(value)
    if (id === undefined) {
        id = ++identitySeq
        identities.set(value, id)
    }
    return `#${id}`
}

const serialize = (value: unknown, ancestors: object[]): string => {
    if (typeof value === 'string') return JSON.stringify(value)
    if (typeof value === 'bigint' || typeof value === 'symbol') throw new TypeError('Not serializable')
    if (typeof value === 'function') return identityOf(value)
    if (typeof value !== 'object' || value === null) return String(value)

    if (ancestors.includes(value)) throw new TypeError('Circular reference')
    const path = [...ancestors, value]

    if (Array.isArray(value)) return `[${value.map(item => serialize(item, path)).join()}]`

    // Everything but a plain object also carries its prototype, so a Date never equals its ISO string
    const prototype: object | null = Object.getPrototypeOf(value)
    const isPlain = prototype === null || Object.getPrototypeOf(prototype) === null
    const prefix = isPlain ? '' : identityOf(prototype)

    const { toJSON } = value as { toJSON?: unknown }
    if (typeof toJSON === 'function') return `${prefix}(${serialize(toJSON.call(value), path)})`

    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    const isOpaque = Object.prototype.toString.call(value) !== '[object Object]' || (!isPlain && keys.length === 0)
    if (isOpaque) return identityOf(value)

    const entries = keys
        .filter(key => record[key] !== undefined)
        .map(key => `${JSON.stringify(key)}:${serialize(record[key], path)}`)
    return `${prefix}{${entries.join()}}`
}

/** Returns null if the arg can't be compared safely, in which case it must not be deduplicated. */
export const argKey = (arg: unknown): string | null => {
    try {
        return serialize(arg, [])
    } catch {
        return typeof arg === 'object' && arg !== null ? identityOf(arg) : null
    }
}
