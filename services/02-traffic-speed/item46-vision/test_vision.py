import unittest
from vision import Sequence, Detector, image, FULL, MODEL
from rules import evaluate
import numpy as np
import cv2


def box(kind,x,y=.6,size=.3):
    return dict(kind=kind,box=[x-size/2,y-size,x+size/2,y],score=.9)


def step(seq,mode,objects,t,zone=FULL,**kw):
    r=seq.update(objects,zone,stamp=t,frame=str(t))
    return {**r,**evaluate(seq,r,dict(mode=mode,**kw),None)}


class VisionTest(unittest.TestCase):
    def test_drive(self):
        z=[[.5,0],[1,0],[1,1],[.5,1]]
        s=Sequence()
        for i,x in enumerate([.37,.45,.53,.61,.58]):
            r=step(s,'02',[box("car",x),box("person",.2),box("bicycle",.15)],i,z)
            self.assertEqual(bool(r["events"]),i==2)
            self.assertEqual([r["motor"],r["walk"],r["bike"]],[1,1,1])
        self.assertEqual(r["flow"]["car_in"],1)
        self.assertEqual(step(s,'02',[box("car",.62)],19,z)["events"],[])
        with self.assertRaises(ValueError):
            step(s,'02',[],19,z)

    def test_still(self):
        s=Sequence()
        self.assertEqual(step(s,'02',[box("bus",.5)],None)["events"],[])
        with self.assertRaises(ValueError):
            s.update([],[[0,0],[1,1]])
        with self.assertRaises(ValueError):
            s.update([],limits=[5,5,10])

    def test_people(self):
        for n,level in [(0,0),(5,1),(10,2),(15,3)]:
            self.assertEqual(step(Sequence(),'01',[box('person',.3)]*n,None)['level'],level)
        s=Sequence()
        for t in range(301):
            r=step(s,'01',[box('person',.5)],t)
        self.assertEqual(r['forecast'],[1]*10)

    def test_crowd(self):
        s=Sequence()
        for t in range(122):
            r=step(s,'05',[box('person',.3+j*.03) for j in range(6 if t else 1)],t)
            self.assertEqual(r['events'],{2:['人数突增'],121:['持续围聚']}.get(t,[]))
        self.assertTrue(step(s,'05',[],122,start='23:00',end='09:00')['quiet'])
        self.assertEqual(step(s,'05',[box('person',.3)],123,exclude=FULL)['effective'],0)

    def test_fast_bicycle(self):
        s=Sequence()
        for t,x in [(0,.3),(.2,.41)]:
            r=step(s,'02',[box('person',.39),box('person',.47),box('bicycle',x)],t)
        self.assertIn('非机动车快速穿行',r['events'])

    def test_fall_timer(self):
        from pose import fall
        for interruption in ([], [(1, False)], [(2, True)]):
            s = Sequence()
            for t in range(21):
                candidates = interruption if t == 6 else [(1, True)]
                self.assertEqual(fall(s, t, candidates, 10), t == 18)
        s = Sequence()
        for t in range(14):
            self.assertEqual(fall(s,t,[(1,True)],10), t == 11)
        s = Sequence()
        for t in range(6):
            self.assertEqual(fall(s,t,[(1,True)],3), t == 4)
        self.assertFalse(fall(Sequence(),None,[(1,True)],10))

    def test_fall_requires_three_consecutive_observations(self):
        from pose import fall
        seq = Sequence()
        # Two sparse frames can span the duration but do not establish persistence.
        signals = [fall(seq, t, [(1, True)], 1) for t in (0, 2, 2.1, 2.2, 5, 7, 7.1)]
        self.assertEqual(signals, [False, False, True, False, False, False, True])
        self.assertFalse(fall(seq, 8, [(1, False)], 1))
        self.assertFalse(fall(seq, 9, [(1, True)], 1))
        self.assertFalse(fall(seq, 10, [(1, True)], 1))
        self.assertTrue(fall(seq, 10.1, [(1, True)], 1))

    def test_fall_geometry(self):
        from pose import posture
        # Only shoulder, hip, knee and ankle pairs; no face positions.
        for name, joints, expected in [
            ('lying', [(20,40),(65,45),(105,42),(150,50)],True),
            ('seated',[(40,20),(42,65),(84,65),(85,115)],False),
            ('squat',[(45,35),(51,70),(81,60),(55,109)],False),
            ('laces',[(80,50),(38,50),(75,68),(82,105)],False),
            ('photo',[(75,50),(35,55),(76,76),(88,84)],False)]:
            p = np.zeros((12,2))
            for i, point in zip((0,6,8,10), joints):
                p[i:i+2] = point
            self.assertEqual(posture(p,np.ones(12),(0,0,180,120))['lying'],expected,name)
            self.assertIsNone(posture(p,np.zeros(12),(0,0,180,120)))

    def test_boundary_jitter(self):
        from traffic_sequences import synthetic
        self.assertEqual(synthetic([])['jitter_fp_per_simulated_hour'],0)

    def test_pose_contact(self):
        from pose import conflict
        def pair(wrist, shift=0, hug=False, track=2):
            a=dict(wrists={4:np.array([wrist,40])},shoulder=np.array([30,40]),length=20,tilted=False)
            b=dict(wrists={4:np.array([30,40])} if hug else {},shoulder=np.array([65+shift,40]),length=20,tilted=True)
            return {1:a,track:b}
        for name, frames, hit in [
            ('approach/recoil', [pair(36),pair(63),pair(38,5)],True),
            ('hug', [pair(36),pair(63,hug=True),pair(38,5)],False),
            ('still', [pair(63)]*3,False), ('play', [pair(36),pair(63),pair(38)],False),
            ('synchronised', [pair(36),pair(39),pair(42)],False),
            ('change pair', [pair(36),pair(63),pair(38,5,track=3)],False),
            ('missing', [pair(36),{},pair(38,5)],False)]:
            s=Sequence()
            self.assertEqual([conflict(s,i*.25,b) for i,b in enumerate(frames)],[False,False,hit],name)
        for t in range(6):
            self.assertEqual(conflict(s,2+t*.25,[pair(36),pair(63),pair(38,5)][t%3]),t==2)

    def test_zone_and_window(self):
        from rules import in_window
        for t, expected in [('22:59',False),('23:00',True),('00:00',True),('01:00',False),('01:01',False)]:
            self.assertEqual(in_window(t,'23:00','01:00'),expected)
        self.assertFalse(in_window('10:00','10:00','10:00'))
        left=[[0,0],[.5,0],[.5,1],[0,1]]
        for x, expected in [(.2,[]),(.6,['人数突增'])]:
            s=Sequence()
            for t,n in enumerate([0,6,0,6,6]):
                r=step(s,'05',[box('person',x+i*.025) for i in range(n)],t,exclude=left)
                self.assertEqual(r['events'],expected if t==4 else [])
            self.assertEqual([n for _,n in r['curve']],[0,6,0,6,6])
        for kind in ('slow','moving','quiet'):
            s=Sequence()
            for t in range(125):
                x=.25+(.16*abs((t%16)-8)/8 if kind=='moving' else 0)
                n=min(6,t//11) if kind=='slow' else 6
                opts={'start':'07:00','end':'09:00'} if kind=='quiet' else {}
                r=step(s,'05',[box('person',x+j*.03) for j in range(n)],t,**opts)
                self.assertFalse(r['events'],kind)

    def test_object_pair_duration(self):
        options=dict(enabled=True,start='07:00',end='09:00')
        for kind in ['cover','hat','cap','mask','scarf','backpack']:
            s=Sequence()
            for t in range(19):
                r=step(s,'08',[box('person',.4,.8,.6),box(kind,.4,.34,.12)],t,**options)
                self.assertEqual(r['events'],['遮挡物持续停留'] if kind=='cover' and t==15 else [])
        s=Sequence()
        for t in range(20):
            r=step(s,'08',[box('person',.4,.8,.6),box('cover',.4,.34,.12)],t,
                   **{**options,'enabled':t!=10})
            self.assertFalse(r['events'])

    def test_parcel_motion(self):
        for motion,expected in [(1,True),(-1,False),(0,False)]:
            s=Sequence()
            for t in (0,1):
                r=step(s,'08',[box('person',.4+.03*t,.8,.5),box('parcel',.53+.03*t*motion,.8,.35)],t,
                       enabled=True,start='07:00',end='09:00')
                self.assertEqual(r['events'],['大件包裹随行'] if t and expected else [])
        self.assertFalse(step(Sequence(),'08',[box('parcel',.4)],0,enabled=True,start='07:00',end='09:00')['events'])

    def test_default_quiet(self):
        self.assertTrue(step(Sequence(),'08',[],1)['quiet'])

    def test_density_region(self):
        from density import regional
        grid=np.zeros((56,84),np.float32)
        grid[10,10]=7
        grid[10,70]=12
        count,heat=regional(grid,[[.5,0],[1,0],[1,1],[.5,1]])
        self.assertEqual(count,12)
        self.assertAlmostEqual(np.sum(heat),12,places=3)
        self.assertEqual(np.sum(np.array(heat)[:,:30]),0)
        r=Sequence().update([],density={'count':count})
        self.assertEqual((r['people'],r['level']),(12,2))

    def test_traffic_box_metric(self):
        from evaluate import measure
        a=box('car',.4)
        b=box('bicycle',.5)
        truth=[box('motor',.4),box('bike',.5),box('person',.2)]
        r=measure([dict(truth=truth,predictions=[a,a,b])],.6)['overall']
        self.assertEqual((r['tp'],r['fp'],r['fn'],r['accuracy']),(2,1,1,.5))

    def test_scale_merge(self):
        from rtdetr import merge_views
        full=[box('car',.5),box('person',.5)]
        tile=[box('truck',.5),box('truck',.5),box('bicycle',.2)]
        tile[-1]['score']=.7
        subjects=merge_views(full,tile,.6,True)
        self.assertEqual([d['kind'] for d in subjects],['car','person'])
        self.assertAlmostEqual(subjects[0]['box'][0],.35)
        self.assertEqual(len(merge_views(full,tile,.6,False)),3)

    def test_empty_image(self):
        raw=cv2.imencode('.png',np.zeros((600,800,3),np.uint8))[1].tobytes()
        self.assertEqual(Detector().detect(image(raw)),[])

    def test_gps_exif_silent_strip(self):
        import io
        from PIL import Image
        from vision import image_with_meta
        im = Image.fromarray(np.zeros((240, 320, 3), np.uint8))
        exif = Image.Exif()
        exif[0x8825] = {1: "N", 2: (30.0, 35.0, 22.0)}
        buf = io.BytesIO()
        im.save(buf, format="JPEG", exif=exif.tobytes(), quality=85)
        raw = buf.getvalue()
        com_payload = b"GPSLatitude=30.5896"
        raw = raw[:2] + b"\xff\xfe" + (len(com_payload) + 2).to_bytes(2, "big") + com_payload + raw[2:]
        rgb, stripped = image_with_meta(raw)
        self.assertTrue(stripped)
        self.assertEqual(rgb.shape, (240, 320, 3))
        self.assertEqual(image(raw).shape, (240, 320, 3))

if __name__=='__main__':
    unittest.main()
