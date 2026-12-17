import { ffi } from "./ffi.ts";
import { cString, os } from "./utils.ts";

export const gobject = ffi.dlopen(
    {
        darwin: "libgobject-2.0.dylib",
        linux: "libgobject-2.0.so",
    }[os],
    {
        g_cclosure_new: {
            parameters: ["function", "pointer", "function"],
            result: "pointer",
        },
        g_signal_connect_closure: {
            parameters: ["pointer", "buffer", "pointer", "i32"],
            result: "u64",
        },
        g_closure_unref: {
            parameters: ["pointer"],
            result: "void",
        },
        g_object_set_property: {
            parameters: [
                "pointer", // instance pointer
                "buffer", // property name
                "pointer", // property value
            ],
            result: "void", // no return value
        },
        g_object_get_property: {
            parameters: [
                "pointer", // instance pointer
                "buffer", // property name
                "pointer", // GValue pointer to store the property value
            ],
            result: "void", // no return value
        },
        g_value_set_string: {
            parameters: [
                "pointer", // GValue pointer
                "buffer", // string value
            ],
            result: "void", // no return value
        },
        g_value_get_string: {
            parameters: [
                "pointer", // GValue pointer
            ],
            result: "pointer", // returns a string value
        },
        g_value_set_object: {
            parameters: [
                "pointer", // GValue pointer
                "pointer", // GObject pointer
            ],
            result: "void", // no return value
        },
        g_value_unset: {
            parameters: [
                "pointer", // GValue pointer
            ],
            result: "void", // no return value
        },
        g_value_init: {
            parameters: [
                "pointer", // GValue pointer
                "u64", // GType
            ],
            result: "pointer", // no return value
        },

        g_value_get_int: {
            parameters: [
                "pointer", // GValue pointer
            ],
            result: "i32", // returns an integer value
        },
        g_value_set_int: {
            parameters: [
                "pointer", // GValue pointer
                "i32", // integer value
            ],
            result: "void", // no return value
        },

        g_value_get_boolean: {
            parameters: [
                "pointer", // GValue pointer
            ],
            result: "bool", // returns a boolean value
        },
        g_value_set_boolean: {
            parameters: [
                "pointer", // GValue pointer
                "bool", // boolean value
            ],
            result: "void", // no return value
        },

        g_strfreev: {
            parameters: [
                "pointer", // pointer to a NULL-terminated array of strings
            ],
            result: "void", // no return value
        },
        g_object_unref: {
            parameters: [
                "pointer", // GObject pointer
            ],
            result: "void", // no return value
        },
    },
);

export class GCallback<const Definition extends Deno.UnsafeCallbackDefinition = Deno.UnsafeCallbackDefinition> {
    private native?: Deno.UnsafeCallback<Definition>;
    private connections = 0;
    // A caller that takes the raw pointer keeps it valid until close().
    private pointerExposed = false;
    private closed = false;

    constructor(
        readonly definition: Definition,
        readonly callback: Deno.UnsafeCallbackFunction<Definition["parameters"], Definition["result"]>,
    ) {}

    private getNative() {
        if (this.closed) throw new Error("Callback is closed");
        return this.native ??= new ffi.UnsafeCallback(this.definition, this.callback);
    }

    private getExternalNative() {
        const native = this.getNative();
        this.pointerExposed = true;
        return native;
    }

    get pointer() {
        return this.getExternalNative().pointer;
    }

    ref() {
        return this.getExternalNative().ref();
    }

    unref() {
        return this.getExternalNative().unref();
    }

    static threadSafe = ffi.UnsafeCallback.threadSafe;

    acquireForSignal() {
        const pointer = this.getNative().pointer;
        this.connections++;
        return pointer;
    }

    releaseFromSignal() {
        this.connections--;
        this.closeIfUnused();
    }

    close() {
        this.closed = true;
        this.closeIfUnused();
    }

    private closeIfUnused() {
        if (this.connections === 0 && (this.closed || !this.pointerExposed)) {
            this.native?.close();
            this.native = undefined;
        }
    }
}

export class DefaultHandler extends GCallback {
    constructor(callback: () => void) {
        super(
            {
                parameters: [],
                result: "void",
            },
            callback,
        );
    }
}

// deno-lint-ignore no-explicit-any
export type AnyGCallback = GCallback<any> | Deno.UnsafeCallback<any>;

// Key by closure address so each connection can keep its own userData.
const signalCallbacks = new Map<string, AnyGCallback>();
const closureKey = (closure: Deno.PointerValue) => ffi.UnsafePointer.value(closure).toString();
const releaseSignalClosure = new ffi.UnsafeCallback(
    { parameters: ["pointer", "pointer"], result: "void" },
    (_userData, closure) => {
        const address = closureKey(closure);
        const callback = signalCallbacks.get(address);
        signalCallbacks.delete(address);
        if (callback instanceof GCallback) callback.releaseFromSignal();
    },
);

export enum GType {
    Invalid = 0 << 2,
    Boolean = 5 << 2,
    Int = 6 << 2,
    UInt = 7 << 2,
    Float = 8 << 2,
    Double = 9 << 2,
    String = 16 << 2,
    Object = 20 << 2,
}
export type AnyGValue = GValue<GType> | boolean | string | number | GObject;

type GTypeValue<Type extends GType> = Type extends GType.String ? string
    : never | Type extends GType.Int ? number
    : never | Type extends GType.Boolean ? boolean
    : never | Type extends GType.Float ? number
    : never | Type extends GType.Double ? number
    : never | Type extends GType.UInt ? number
    : never | Type extends GType.Invalid ? never
    : never | Type extends GType.Object ? GObject
    : never;

export class GValue<Type extends GType> {
    public internalPointer: Deno.PointerValue;
    private buffer: BigUint64Array<ArrayBuffer>;
    constructor(private type: Type) {
        // GValue contains a GType and two 64-bit data slots on the supported 64-bit targets.
        this.buffer = new BigUint64Array(3);
        this.internalPointer = ffi.UnsafePointer.of(this.buffer);
        gobject.symbols.g_value_init(this.internalPointer, BigInt(type));
    }

    set value(value: GTypeValue<Type>) {
        if (this.type === GType.String) {
            gobject.symbols.g_value_set_string(
                this.internalPointer,
                cString(value as string),
            );
        } else if (this.type === GType.Int) {
            gobject.symbols.g_value_set_int(
                this.internalPointer,
                value as number,
            );
        } else if (this.type === GType.Boolean) {
            gobject.symbols.g_value_set_boolean(
                this.internalPointer,
                value as boolean,
            );
        } else if (this.type === GType.Object) {
            gobject.symbols.g_value_set_object(
                this.internalPointer,
                (value as GObject).internalPointer,
            );
        } else {throw new Error(
                `Unsupported GType for setting value: ${this.type}`,
            );}
    }

    static of<Type extends GType>(
        type: Type,
        value: GTypeValue<Type>,
    ): GValue<Type> {
        const gvalue = new GValue(type);
        try {
            gvalue.value = value;
            return gvalue;
        } catch (error) {
            gvalue[Symbol.dispose]();
            throw error;
        }
    }

    static from(value: AnyGValue): GValue<GType> {
        if (value instanceof GValue) {
            return value;
        } else if (typeof value === "string") {
            return GValue.of(GType.String, value);
        } else if (typeof value === "number") {
            return GValue.of(GType.Int, value);
        } else if (typeof value === "boolean") {
            return GValue.of(GType.Boolean, value);
        } else if (value instanceof GObject) {
            return GValue.of(GType.Object, value);
        }
        throw new Error("Unsupported value type for GValue conversion");
    }

    [Symbol.dispose]() {
        if (this.internalPointer === null) return;
        gobject.symbols.g_value_unset(this.internalPointer);
        this.internalPointer = null;
    }
}

export class GStrv {
    constructor(public internalPointer: Deno.PointerValue) {
    }

    toArray(): string[] {
        const view = new ffi.UnsafePointerView(this.internalPointer!);
        let bufferIndex = 0;
        const list: string[] = [];
        while (true) {
            const addr = view.getBigUint64(bufferIndex * 8);
            if (addr === 0n) break;
            const strPtr = ffi.UnsafePointer.create(addr);
            list.push(new ffi.UnsafePointerView(strPtr!).getCString());
            bufferIndex++;
        }
        return list;
    }

    [Symbol.dispose]() {
        gobject.symbols.g_strfreev(this.internalPointer);
    }
}
export class GObject {
    constructor(public internalPointer: Deno.PointerValue, private readonly ownsReference = true) {
        if (this.internalPointer === null) {
            throw new Error("Failed to create GtkWidget");
        }
    }

    connect(
        signal: string,
        callback: AnyGCallback,
        userData?: Deno.PointerValue,
    ) {
        if (this.internalPointer === null) throw new Error("Cannot connect a disposed GObject");
        const name = cString(signal);
        const pointer = callback instanceof GCallback ? callback.acquireForSignal() : callback.pointer;
        let closure: Deno.PointerValue = null;
        let connected = false;
        try {
            closure = gobject.symbols.g_cclosure_new(pointer, userData ?? null, releaseSignalClosure.pointer);
            if (closure === null) throw new Error("Failed to create signal closure");
            signalCallbacks.set(closureKey(closure), callback);
            // GLib takes the floating reference when the connection succeeds.
            connected = gobject.symbols.g_signal_connect_closure(this.internalPointer, name, closure, 0) !== 0n;
        } finally {
            if (closure === null) {
                if (callback instanceof GCallback) callback.releaseFromSignal();
            } else if (!connected) {
                gobject.symbols.g_closure_unref(closure);
            }
        }
        return this;
    }

    setProperty(propertyName: string, value: AnyGValue) {
        const propertyValue = GValue.from(value);
        try {
            gobject.symbols.g_object_set_property(
                this.internalPointer,
                cString(propertyName),
                propertyValue.internalPointer,
            );
        } finally {
            if (!(value instanceof GValue)) propertyValue[Symbol.dispose]();
        }
        return this;
    }

    [Symbol.dispose]() {
        if (!this.ownsReference || this.internalPointer === null) return;
        const pointer = this.internalPointer;
        this.internalPointer = null;
        gobject.symbols.g_object_unref(pointer);
    }
    // getProperty<Type extends GType>(propertyName: string, type: Type): GTypeValue<Type> {
    //     const value = gvalue.init(type);
    //     gobject.symbols.g_object_get_property(this.internalPointer, cString(propertyName), value.internalPointer);
    //     return value;
    // }
}

export class GInitiallyUnowned extends GObject {}
