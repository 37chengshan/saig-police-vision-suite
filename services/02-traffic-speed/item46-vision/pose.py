"""Offline RTMPose body joints. No face positions are decoded or stored."""
from contextlib import redirect_stdout
from functools import lru_cache
from pathlib import Path
import hashlib
import math
import sys
import numpy as np


@lru_cache(1)
def pose_net():
    path = Path(__file__).parent / 'models/pose.onnx'
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != '9aeb635b83f86aea45cf45d85798f7eba1a162de8e0d721c44e54fe5eebaf47d':
        raise ValueError('请检查 RTMPose-s 本地权重')
    # rtmlib prints its backend at construction. stdout belongs to the JSON worker.
    with redirect_stdout(sys.stderr):
        from rtmlib import RTMPose
        return RTMPose(str(path), backend='opencv', device='cpu')


def posture(points, scores, box):
    """COCO joints 5–16 in pixel coordinates, with unreliable sides excluded."""
    def pair(i):
        valid = scores[i:i+2] >= .32
        return points[i:i+2][valid].mean(0) if valid.any() else None

    shoulder, hip, knee, ankle = (pair(i) for i in (0, 6, 8, 10))
    if shoulder is None or hip is None:
        return None
    length = math.dist(hip, shoulder)
    if length < 4:
        return None
    x, y, r, b = box
    dx, dy = np.abs(hip - shoulder)
    # A bent torso alone also occurs when tying shoes. Require a low hip and
    # either an extended thigh along the trunk or a strongly horizontal crop.
    axis = (hip - shoulder) / length
    extended = knee is not None and np.dot(knee - hip, axis) > .3 * length
    low = ankle is None or ankle[1] - hip[1] < .85 * length
    lying = (dx > 1.35 * dy and r-x > 1.15 * (b-y) and low and
             (extended or (knee is None and r-x > 1.8 * (b-y))))
    wrists = {i: points[i] for i in (4, 5) if scores[i] >= .4}
    return dict(shoulder=shoulder, hip=hip, wrists=wrists, lying=bool(lying),
                tilted=bool(dx > .45 * dy), length=length)


def skeleton(rgb, person):
    h, w = rgb.shape[:2]
    box = np.asarray(person['box']) * [w, h, w, h]
    net = pose_net()
    frame, center, scale = net.preprocess(rgb, box.tolist())
    from rtmlib.tools.pose_estimation.post_processings import get_simcc_maximum
    x, y = net.inference(frame)
    coords, scores = get_simcc_maximum(x[:,5:17,:], y[:,5:17,:])
    points = (coords / 2 / net.model_input_size - .5) * scale + center
    return posture(points[0], scores[0], box)


def fall(seq, stamp, candidates, duration):
    if stamp is None:
        seq.falls = {}
        seq.last_fall_stamp = None
        return False
    if not 1 <= duration <= 300:
        raise ValueError('倒地持续时间须为 1–300 秒')
    previous = getattr(seq, 'last_fall_stamp', None)
    prior = seq.falls if previous is not None and 0 < stamp - previous <= 2 else {}
    live = {}
    trigger = False
    for track, lying in candidates:
        if not lying:
            continue
        start, count, reported = prior.get(track, (stamp, 0, False))
        count += 1
        reached = count >= 3 and stamp - start > duration
        if reached and not reported:
            trigger = True
        live[track] = (start, count, reported or reached)
    seq.falls = live
    seq.last_fall_stamp = stamp
    return trigger


def conflict(seq, stamp, bodies):
    """Require a fast approach, trunk displacement and withdrawal by the same wrist."""
    if stamp is None:
        return False
    old = getattr(seq, 'interactions', {})
    active = {}
    recent = {k: t for k, t in getattr(seq, 'notified', {}).items() if stamp-t < 5}
    hit = False
    for i, a in bodies.items():
        for j, b in bodies.items():
            if i == j:
                continue
            scale = (a['length'] + b['length']) / 2
            offset = b['shoulder'] - a['shoulder']
            if np.linalg.norm(offset) > 2.8 * scale:
                continue
            if any(math.dist(p, a['shoulder']) < .65 * scale for p in b['wrists'].values()):
                continue  # mutual close contact, e.g. embrace
            pair = tuple(sorted((i, j)))
            for side, wrist in a['wrists'].items():
                key = i, j, side
                distance = math.dist(wrist, b['shoulder']) / scale
                previous = old.get(key)
                approach = None
                if previous:
                    t, gap, relative, approach = previous
                    dt = stamp - t
                    if dt > 1.25:
                        approach = None
                    elif gap-distance >= max(.35, .65*dt) and distance < .7:
                        approach = (stamp, relative)
                    elif approach is not None:
                        start, origin = approach
                        if stamp-start > 1.5:
                            approach = None
                        elif distance-gap >= max(.3, .5*dt) and distance > .75:
                            recoil = np.linalg.norm(offset-origin) / scale
                            if recoil >= .14 and b['tilted'] and pair not in recent:
                                recent[pair] = stamp
                                hit = True
                            approach = None
                active[key] = stamp, distance, offset, approach
    seq.interactions, seq.notified = active, recent
    return hit
