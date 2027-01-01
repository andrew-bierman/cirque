import dist,copy,gzip
from dist3 import *
q,Y,Z,SS,F=folds(T);c=conf(q,Y,Z)
m,mu,sd,t=dist.distill(T,1,k=8);mlp=export(m,mu,sd)
mlp["mondrianConformal"]=dict(featureIndex=2,binEdges=E,lowerOffsetsCm=[round(v,3) for v in c[0]],upperOffsetsCm=[round(v,3) for v in c[1]])
b=json.load(open(os.path.expanduser("~/.cache/cirque/cirque30/cirque-3.0-conus.json")))
b["version"]="cirque-4.0-conus";b["mlp"]=mlp;b["r2Key"]="models/cirque-4.0-conus.json";b.pop("calibration",None)
b["metadata"]=dict(label="hand-measured 24 h new snow (NOAA COOP, CoCoRaHS)",winters=["2023-24","2024-25"],stations=len({r["st"] for r in T}),stationDays=len(T))
json.dump(b,open("cirque-4.0-conus.json","w"));print(os.path.getsize("cirque-4.0-conus.json"),mlp["mondrianConformal"],b["metadata"])
