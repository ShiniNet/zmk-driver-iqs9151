import { BinaryReader, BinaryWriter } from "@bufbuild/protobuf/wire";

export const FRAMING_SOF = 0xab;
export const FRAMING_ESC = 0xac;
export const FRAMING_EOF = 0xad;

export function encodeStudioFrame(payload: Uint8Array): Uint8Array {
  const out: number[] = [FRAMING_SOF];
  for (let i = 0; i < payload.length; i++) {
    const b = payload[i];
    if (b === FRAMING_SOF || b === FRAMING_ESC || b === FRAMING_EOF) {
      out.push(FRAMING_ESC);
    }
    out.push(b);
  }
  out.push(FRAMING_EOF);
  return new Uint8Array(out);
}

export class StudioFrameDecoder {
  private state: "idle" | "data" | "escaped" = "idle";
  private buf: number[] = [];

  push(chunk: Uint8Array, onFrame: (frame: Uint8Array) => void): void {
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      if (this.state === "idle") {
        if (b === FRAMING_SOF) {
          this.buf = [];
          this.state = "data";
        }
      } else if (this.state === "data") {
        if (b === FRAMING_ESC) {
          this.state = "escaped";
        } else if (b === FRAMING_EOF) {
          onFrame(new Uint8Array(this.buf));
          this.buf = [];
          this.state = "idle";
        } else if (b === FRAMING_SOF) {
          this.buf = [];
          this.state = "data";
        } else {
          this.buf.push(b);
        }
      } else {
        this.buf.push(b);
        this.state = "data";
      }
    }
  }
}

export const LockState = {
  ZMK_STUDIO_CORE_LOCK_STATE_LOCKED: 0,
  ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED: 1,
} as const;
export type LockState = (typeof LockState)[keyof typeof LockState];

export const ErrorConditions = {
  GENERIC: 0,
  UNLOCK_REQUIRED: 1,
  RPC_NOT_FOUND: 2,
  MSG_DECODE_FAILED: 3,
  MSG_ENCODE_FAILED: 4,
} as const;
export type ErrorConditions = (typeof ErrorConditions)[keyof typeof ErrorConditions];

export interface CoreRequest {
  getDeviceInfo?: boolean;
  getLockState?: boolean;
  lock?: boolean;
  resetSettings?: boolean;
}

export interface GetDeviceInfoResponse {
  name: string;
  serialNumber: Uint8Array;
}

export interface CoreResponse {
  getDeviceInfo?: GetDeviceInfoResponse;
  getLockState?: LockState;
  resetSettings?: boolean;
}

export interface CoreNotification {
  lockStateChanged?: LockState;
}

export interface CustomSubsystemInfo {
  index: number;
  identifier: string;
  uiUrl: string[];
}

export interface CustomRequest {
  listCustomSubsystems?: Record<string, never>;
  call?: {
    subsystemIndex: number;
    payload: Uint8Array;
  };
}

export interface CustomResponse {
  listCustomSubsystems?: {
    subsystems: CustomSubsystemInfo[];
  };
  call?: {
    subsystemIndex: number;
    payload: Uint8Array;
  };
}

export interface CustomNotification {
  customNotification?: {
    subsystemIndex: number;
    payload: Uint8Array;
  };
}

export interface MetaResponse {
  noResponse?: boolean;
  simpleError?: ErrorConditions;
}

export interface StudioRequest {
  requestId: number;
  core?: CoreRequest;
  custom?: CustomRequest;
}

export interface StudioRequestResponse {
  requestId: number;
  meta?: MetaResponse;
  core?: CoreResponse;
  custom?: CustomResponse;
}

export interface StudioNotification {
  core?: CoreNotification;
  custom?: CustomNotification;
}

export interface StudioResponse {
  requestResponse?: StudioRequestResponse;
  notification?: StudioNotification;
}

function encodeCoreRequest(msg: CoreRequest, writer: BinaryWriter): void {
  if (msg.getDeviceInfo !== undefined) writer.uint32(8).bool(msg.getDeviceInfo);
  if (msg.getLockState !== undefined) writer.uint32(16).bool(msg.getLockState);
  if (msg.lock !== undefined) writer.uint32(24).bool(msg.lock);
  if (msg.resetSettings !== undefined) writer.uint32(32).bool(msg.resetSettings);
}

function decodeCoreRequest(reader: BinaryReader, length: number): CoreRequest {
  const end = reader.pos + length;
  const msg: CoreRequest = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1:
        msg.getDeviceInfo = reader.bool();
        continue;
      case 2:
        msg.getLockState = reader.bool();
        continue;
      case 3:
        msg.lock = reader.bool();
        continue;
      case 4:
        msg.resetSettings = reader.bool();
        continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeCoreResponse(msg: CoreResponse, writer: BinaryWriter): void {
  if (msg.getDeviceInfo !== undefined) {
    const w = writer.uint32(10).fork();
    if (msg.getDeviceInfo.name !== "") w.uint32(10).string(msg.getDeviceInfo.name);
    if (msg.getDeviceInfo.serialNumber.length > 0) {
      w.uint32(18).bytes(msg.getDeviceInfo.serialNumber);
    }
    w.join();
  }
  if (msg.getLockState !== undefined) {
    writer.uint32(16).int32(msg.getLockState);
  }
  if (msg.resetSettings !== undefined) {
    writer.uint32(32).bool(msg.resetSettings);
  }
}

function decodeCoreResponse(reader: BinaryReader, length: number): CoreResponse {
  const end = reader.pos + length;
  const msg: CoreResponse = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1: {
        const subEnd = reader.pos + reader.uint32();
        const info: GetDeviceInfoResponse = { name: "", serialNumber: new Uint8Array(0) };
        while (reader.pos < subEnd) {
          const subTag = reader.uint32();
          switch (subTag >>> 3) {
            case 1:
              info.name = reader.string();
              continue;
            case 2:
              info.serialNumber = reader.bytes();
              continue;
          }
          reader.skip(subTag & 7);
        }
        msg.getDeviceInfo = info;
        continue;
      }
      case 2:
        msg.getLockState = reader.int32() as LockState;
        continue;
      case 4:
        msg.resetSettings = reader.bool();
        continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeCoreNotification(msg: CoreNotification, writer: BinaryWriter): void {
  if (msg.lockStateChanged !== undefined) {
    writer.uint32(8).int32(msg.lockStateChanged);
  }
}

function decodeCoreNotification(reader: BinaryReader, length: number): CoreNotification {
  const end = reader.pos + length;
  const msg: CoreNotification = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1:
        msg.lockStateChanged = reader.int32() as LockState;
        continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeCustomRequest(msg: CustomRequest, writer: BinaryWriter): void {
  if (msg.listCustomSubsystems !== undefined) {
    writer.uint32(10).fork().join();
  }
  if (msg.call !== undefined) {
    const w = writer.uint32(18).fork();
    if (msg.call.subsystemIndex !== 0) w.uint32(8).uint32(msg.call.subsystemIndex);
    if (msg.call.payload.length > 0) w.uint32(18).bytes(msg.call.payload);
    w.join();
  }
}

function decodeCustomRequest(reader: BinaryReader, length: number): CustomRequest {
  const end = reader.pos + length;
  const msg: CustomRequest = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1: {
        const subLen = reader.uint32();
        reader.pos += subLen;
        msg.listCustomSubsystems = {};
        continue;
      }
      case 2: {
        const subEnd = reader.pos + reader.uint32();
        const call = { subsystemIndex: 0, payload: new Uint8Array(0) };
        while (reader.pos < subEnd) {
          const subTag = reader.uint32();
          switch (subTag >>> 3) {
            case 1:
              call.subsystemIndex = reader.uint32();
              continue;
            case 2:
              call.payload = reader.bytes();
              continue;
          }
          reader.skip(subTag & 7);
        }
        msg.call = call;
        continue;
      }
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeCustomResponse(msg: CustomResponse, writer: BinaryWriter): void {
  if (msg.listCustomSubsystems !== undefined) {
    const w = writer.uint32(10).fork();
    for (const sub of msg.listCustomSubsystems.subsystems) {
      const sw = w.uint32(10).fork();
      if (sub.index !== 0) sw.uint32(8).uint32(sub.index);
      if (sub.identifier !== "") sw.uint32(18).string(sub.identifier);
      for (const u of sub.uiUrl) sw.uint32(26).string(u);
      sw.join();
    }
    w.join();
  }
  if (msg.call !== undefined) {
    const w = writer.uint32(18).fork();
    if (msg.call.subsystemIndex !== 0) w.uint32(8).uint32(msg.call.subsystemIndex);
    if (msg.call.payload.length > 0) w.uint32(18).bytes(msg.call.payload);
    w.join();
  }
}

function decodeCustomResponse(reader: BinaryReader, length: number): CustomResponse {
  const end = reader.pos + length;
  const msg: CustomResponse = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1: {
        const subEnd = reader.pos + reader.uint32();
        const subsystems: CustomSubsystemInfo[] = [];
        while (reader.pos < subEnd) {
          const subTag = reader.uint32();
          if (subTag >>> 3 === 1) {
            const infoEnd = reader.pos + reader.uint32();
            const info: CustomSubsystemInfo = { index: 0, identifier: "", uiUrl: [] };
            while (reader.pos < infoEnd) {
              const infoTag = reader.uint32();
              switch (infoTag >>> 3) {
                case 1:
                  info.index = reader.uint32();
                  continue;
                case 2:
                  info.identifier = reader.string();
                  continue;
                case 3:
                  info.uiUrl.push(reader.string());
                  continue;
              }
              reader.skip(infoTag & 7);
            }
            subsystems.push(info);
            continue;
          }
          reader.skip(subTag & 7);
        }
        msg.listCustomSubsystems = { subsystems };
        continue;
      }
      case 2: {
        const subEnd = reader.pos + reader.uint32();
        const call = { subsystemIndex: 0, payload: new Uint8Array(0) };
        while (reader.pos < subEnd) {
          const subTag = reader.uint32();
          switch (subTag >>> 3) {
            case 1:
              call.subsystemIndex = reader.uint32();
              continue;
            case 2:
              call.payload = reader.bytes();
              continue;
          }
          reader.skip(subTag & 7);
        }
        msg.call = call;
        continue;
      }
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeCustomNotification(msg: CustomNotification, writer: BinaryWriter): void {
  if (msg.customNotification !== undefined) {
    const w = writer.uint32(10).fork();
    if (msg.customNotification.subsystemIndex !== 0) {
      w.uint32(8).uint32(msg.customNotification.subsystemIndex);
    }
    if (msg.customNotification.payload.length > 0) {
      w.uint32(18).bytes(msg.customNotification.payload);
    }
    w.join();
  }
}

function decodeCustomNotification(reader: BinaryReader, length: number): CustomNotification {
  const end = reader.pos + length;
  const msg: CustomNotification = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    if (tag >>> 3 === 1) {
      const subEnd = reader.pos + reader.uint32();
      const cn = { subsystemIndex: 0, payload: new Uint8Array(0) };
      while (reader.pos < subEnd) {
        const subTag = reader.uint32();
        switch (subTag >>> 3) {
          case 1:
            cn.subsystemIndex = reader.uint32();
            continue;
          case 2:
            cn.payload = reader.bytes();
            continue;
        }
        reader.skip(subTag & 7);
      }
      msg.customNotification = cn;
      continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

function encodeMetaResponse(msg: MetaResponse, writer: BinaryWriter): void {
  if (msg.noResponse !== undefined) writer.uint32(8).bool(msg.noResponse);
  if (msg.simpleError !== undefined) writer.uint32(16).int32(msg.simpleError);
}

function decodeMetaResponse(reader: BinaryReader, length: number): MetaResponse {
  const end = reader.pos + length;
  const msg: MetaResponse = {};
  while (reader.pos < end) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1:
        msg.noResponse = reader.bool();
        continue;
      case 2:
        msg.simpleError = reader.int32() as ErrorConditions;
        continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

export function encodeStudioRequest(msg: StudioRequest): Uint8Array {
  const writer = new BinaryWriter();
  if (msg.requestId !== 0) writer.uint32(8).uint32(msg.requestId);
  if (msg.core !== undefined) {
    const w = writer.uint32(26).fork();
    encodeCoreRequest(msg.core, w);
    w.join();
  }
  if (msg.custom !== undefined) {
    const w = writer.uint32(802).fork();
    encodeCustomRequest(msg.custom, w);
    w.join();
  }
  return writer.finish();
}

export function decodeStudioRequest(bytes: Uint8Array): StudioRequest {
  const reader = new BinaryReader(bytes);
  const msg: StudioRequest = { requestId: 0 };
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1:
        msg.requestId = reader.uint32();
        continue;
      case 3:
        msg.core = decodeCoreRequest(reader, reader.uint32());
        continue;
      case 100:
        msg.custom = decodeCustomRequest(reader, reader.uint32());
        continue;
    }
    reader.skip(tag & 7);
  }
  return msg;
}

export function encodeStudioResponse(msg: StudioResponse): Uint8Array {
  const writer = new BinaryWriter();
  if (msg.requestResponse !== undefined) {
    const rr = msg.requestResponse;
    const w = writer.uint32(10).fork();
    if (rr.requestId !== 0) w.uint32(8).uint32(rr.requestId);
    if (rr.meta !== undefined) {
      const mw = w.uint32(18).fork();
      encodeMetaResponse(rr.meta, mw);
      mw.join();
    }
    if (rr.core !== undefined) {
      const cw = w.uint32(26).fork();
      encodeCoreResponse(rr.core, cw);
      cw.join();
    }
    if (rr.custom !== undefined) {
      const cuw = w.uint32(802).fork();
      encodeCustomResponse(rr.custom, cuw);
      cuw.join();
    }
    w.join();
  }
  if (msg.notification !== undefined) {
    const n = msg.notification;
    const w = writer.uint32(18).fork();
    if (n.core !== undefined) {
      const cw = w.uint32(18).fork();
      encodeCoreNotification(n.core, cw);
      cw.join();
    }
    if (n.custom !== undefined) {
      const cuw = w.uint32(802).fork();
      encodeCustomNotification(n.custom, cuw);
      cuw.join();
    }
    w.join();
  }
  return writer.finish();
}

export function decodeStudioResponse(bytes: Uint8Array): StudioResponse {
  const reader = new BinaryReader(bytes);
  const msg: StudioResponse = {};
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    switch (tag >>> 3) {
      case 1: {
        const end = reader.pos + reader.uint32();
        const rr: StudioRequestResponse = { requestId: 0 };
        while (reader.pos < end) {
          const subTag = reader.uint32();
          switch (subTag >>> 3) {
            case 1:
              rr.requestId = reader.uint32();
              continue;
            case 2:
              rr.meta = decodeMetaResponse(reader, reader.uint32());
              continue;
            case 3:
              rr.core = decodeCoreResponse(reader, reader.uint32());
              continue;
            case 100:
              rr.custom = decodeCustomResponse(reader, reader.uint32());
              continue;
          }
          reader.skip(subTag & 7);
        }
        msg.requestResponse = rr;
        continue;
      }
      case 2: {
        const end = reader.pos + reader.uint32();
        const n: StudioNotification = {};
        while (reader.pos < end) {
          const subTag = reader.uint32();
          switch (subTag >>> 3) {
            case 2:
              n.core = decodeCoreNotification(reader, reader.uint32());
              continue;
            case 100:
              n.custom = decodeCustomNotification(reader, reader.uint32());
              continue;
          }
          reader.skip(subTag & 7);
        }
        msg.notification = n;
        continue;
      }
    }
    reader.skip(tag & 7);
  }
  return msg;
}
