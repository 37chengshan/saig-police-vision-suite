import os,sys,json,hashlib
from pathlib import Path
sys.path.insert(0,str(Path('tinydeps').resolve()))
os.environ['YOLO_AUTOINSTALL']='false';os.environ['YOLO_CONFIG_DIR']=str(Path('yconfig').resolve());os.environ['YOLO_OFFLINE']='true'
import torch, numpy as np,onnx
from onnx import helper,numpy_helper
from ultralytics import YOLO
from ultralytics.nn.modules import Detect

torch.set_num_threads(2)
for model_id in ['yolo26s','yolo26n','yolo11s']:
    path=Path(model_id+'-w8.onnx')
    if path.is_file():continue
    net=YOLO(model_id+'.pt').model.cpu().float().fuse().eval();head=net.model[-1]
    assert isinstance(head,Detect)
    if getattr(head,'end2end',False):head.end2end=False
    head.export=True;head.format='onnx';head.dynamic=False;head.max_det=300
    sample=torch.zeros(1,3,832,832)
    with torch.inference_mode():
        shape=net(sample).shape;print(model_id,shape,flush=True);assert shape[1]==84
        torch.onnx.export(net,(sample,),model_id+'.onnx',opset_version=17,input_names=['images'],output_names=['output0'],dynamo=False,do_constant_folding=True)
    g=onnx.load(model_id+'.onnx');initial={a.name:a for a in g.graph.initializer};inits=[];dequant=[];removed=set()
    for node in g.graph.node:
        if node.op_type!='Conv' or node.input[1] not in initial or node.input[1] in removed:continue
        name=node.input[1];w=numpy_helper.to_array(initial[name]);s=np.maximum(np.abs(w).max(axis=(1,2,3))/127,np.float32(1.e-10)).astype(np.float32)
        q=np.rint(w/s[:,None,None,None]).clip(-127,127).astype(np.int8);zp=np.zeros(len(s),np.int8)
        inits.extend([numpy_helper.from_array(a,name+suffix) for a,suffix in [(q,'_q'),(s,'_scale'),(zp,'_zero')]])
        dequant.append(helper.make_node('DequantizeLinear',[name+'_q',name+'_scale',name+'_zero'],[name],axis=0));removed.add(name)
    nodes=dequant+list(g.graph.node);del g.graph.node[:];g.graph.node.extend(nodes)
    arrays=[a for a in g.graph.initializer if a.name not in removed]+inits;del g.graph.initializer[:];g.graph.initializer.extend(arrays)
    onnx.checker.check_model(g);onnx.save(g,str(path));print(model_id,len(removed),path.stat().st_size,hashlib.sha256(path.read_bytes()).hexdigest(),flush=True)
