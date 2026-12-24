# Writes the weights of the face detector for the phone (web/face-net.bin): the same numbers in the order web/face.js reads them, as 16-bit floats. Run by hand if the model ever changes: python3 to-web.py
import onnx, numpy as np
from onnx import numpy_helper as nh
g = onnx.load('face_detection_yunet_2023mar_320.onnx').graph
w = {i.name: nh.to_array(i) for i in g.initializer}
out = [w[x].astype('<f2').ravel() for n in g.node if n.op_type == 'Conv' for x in n.input[1:]]
np.concatenate(out).tofile('../../../web/face-net.bin')
print(sum(o.size for o in out), 'numbers')
