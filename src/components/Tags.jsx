import { FaLocationDot, FaLaptopCode, FaCode } from 'react-icons/fa6';
import { FaServer, FaDatabase, FaCloud } from 'react-icons/fa';
import { GrLanguage } from "react-icons/gr";

export default function Tags() {
  return (
    <div className="flex flex-wrap gap-1 z-10 gap-y-2 sm:gap-y-3 bg-black1 border rounded-10 border-light-black p-2">
      <Tag><FaLocationDot className="text-primary" />jeddah</Tag>
      <Tag><GrLanguage className="text-primary" />English - arabic</Tag>
      <Tag><FaLaptopCode className="text-primary" />IT</Tag>
      <Tag><FaCode className="text-primary" />SWE</Tag>
      <Tag><FaServer className="text-primary" />backend</Tag>
      <Tag><FaDatabase className="text-primary" />Database</Tag>
      <Tag><FaCloud className="text-primary" />Cloud</Tag>
    </div>
  );
}

function Tag({ children }) {
  return (
    <div className="w-fit flex gap-2 justify-center items-center border py-1 px-2 rounded-full border-light-black bg-black capitalize text-xs">
      {children}
    </div>
  );
}
