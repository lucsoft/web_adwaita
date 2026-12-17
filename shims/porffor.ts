import { dlopen, DynamicLibrary, getRawPointer, getUint64, suffix, toString } from "node:ffi";

const linuxLibraries = {
    "libadwaita-1.so": "libadwaita-1.so.0",
    "libgtk-4.so": "libgtk-4.so.1",
    "libgio-2.0.so": "libgio-2.0.so.0",
    "libgobject-2.0.so": "libgobject-2.0.so.0",
};

function nativeType(type) {
    return type === "bool" ? "i32" : type;
}

function fromNative(type, value) {
    if (type === "bool") return value !== 0;
    if ((type === "pointer" || type === "buffer" || type === "function") && value === 0n) return null;
    return value;
}

function toNative(type, value) {
    if (type === "bool") return value ? 1 : 0;
    return value;
}

function signature(definition) {
    return {
        arguments: definition.parameters.map(nativeType),
        return: nativeType(definition.result),
    };
}

function open(path, definitions) {
    const { lib } = dlopen(linuxLibraries[path] ?? path);
    const symbols = {};
    for (const [name, definition] of Object.entries(definitions)) {
        const call = lib.getFunction(name, signature(definition));
        symbols[name] = (...args) => {
            const nativeArgs = args.map((arg, index) => toNative(definition.parameters[index], arg));
            return fromNative(definition.result, call(...nativeArgs));
        };
    }
    return { symbols, close: () => lib.close() };
}

const callbackLibrary = new DynamicLibrary(null);

class UnsafeCallback {
    constructor(definition, callback) {
        this.pointer = callbackLibrary.registerCallback(signature(definition), (...args) => {
            const values = args.map((arg, index) => fromNative(definition.parameters[index], arg));
            return toNative(definition.result, callback(...values));
        });
    }

    close() {
        callbackLibrary.unregisterCallback(this.pointer);
    }
}

class UnsafePointerView {
    constructor(pointer) {
        this.pointer = pointer;
    }

    getCString() {
        return toString(this.pointer);
    }

    getBigUint64(offset) {
        return getUint64(this.pointer, offset);
    }
}

export const ffi = {
    build: { os: suffix === "dylib" ? "darwin" : "linux" },
    exit: callbackLibrary.getFunction("exit", { arguments: ["i32"], return: "void" }),
    dlopen: open,
    UnsafeCallback,
    UnsafePointer: {
        of: getRawPointer,
        value: (pointer) => pointer ?? 0n,
        create: (address) => address === 0n ? null : address,
    },
    UnsafePointerView,
};
